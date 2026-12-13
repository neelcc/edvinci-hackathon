import { useEffect, useRef, useState } from "react";
import { useMotionValue, motion } from "motion/react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AudioLines,
  Mic,
  MicOff,
  PhoneOff,
  TextAlignStart,
  Clock3,
  X,
  RotateCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { DocumentSelector } from "@/components/DocumentSelector";
import { api, ApiError } from "@/lib/api";
import { documents, type DocumentRow } from "../documents/data";
import { outline } from "../practice/data";
import {
  base,
  detail,
  list,
  view,
  expired,
  clock,
  limit,
  finish,
  type Detail,
  type Turn,
  type VoiceState,
} from "./data";
import { Pip } from "./Pip";
import { Voice, voiceError } from "./voice";
import { Notice } from "./Notice";

const states = {
  idle: "Ready to learn",
  connecting: "Connecting…",
  listening: "Listening",
  thinking: "Thinking…",
  speaking: "Speaking",
  offline: "Disconnected",
  ending: "Reviewing your explanation…",
};
function Timer({ start }: { start: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const elapsed = Math.min(limit, now - Date.parse(start));
  return (
    <span className="rc-time">
      <Clock3 size={14} />
      {clock(elapsed)} / 12:00
    </span>
  );
}
export function Studio({
  docs,
  saved,
}: {
  docs: DocumentRow[];
  saved?: Detail;
}) {
  const input = useMotionValue(0),
    output = useMotionValue(0);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState("");
  const [switching, setSwitching] = useState(false);
  const ready = docs.filter((d) => d.status === "READY");
  const [selected, setSelected] = useState(
    saved?.documentId ?? ready[0]?.id ?? "",
  );
  const [section, setSection] = useState("");
  const [session, setSession] = useState(saved);
  const doc = session
    ? docs.find((d) => d.id === session.documentId)
    : (ready.find((d) => d.id === selected) ?? ready[0]);
  const q = useQuery({
    ...outline(doc?.id ?? "", doc?.revision ?? null),
    enabled: !!doc && !session && doc.status === "READY",
  });
  const options =
    q.data?.revision === doc?.revision ? (q.data?.sections ?? []) : [];
  const [state, setState] = useState<VoiceState>(saved ? "offline" : "idle");
  const [muted, setMuted] = useState(false),
    [show, setShow] = useState(false);
  const [turns, setTurns] = useState<Turn[]>(saved?.turns ?? []);
  const [problem, setProblem] = useState<Error | null>(null);
  const voice = useRef<Voice | null>(null);
  const attempt = useRef({ key: "", clientId: "" });
  const transcript = useRef<HTMLDivElement>(null);
  const navigate = useNavigate(),
    client = useQueryClient();
  const create = useMutation({
    mutationFn: ({
      id,
      sectionId,
      clientId,
    }: {
      id: string;
      sectionId: string;
      clientId: string;
    }) => api<Detail>(base(id), undefined, { sectionId, clientId }),
    networkMode: "always",
    onSuccess: (s) => {
      client.setQueryData(detail(s.documentId, s.id).queryKey, s);
      void client.invalidateQueries({ queryKey: list(s.documentId).queryKey });
    },
  });
  const end = useMutation({
    mutationFn: finish,
    networkMode: "always",
    onError: (_error, s) => {
      void client.invalidateQueries({
        queryKey: detail(s.documentId, s.id).queryKey,
      });
      void client.invalidateQueries({ queryKey: list(s.documentId).queryKey });
    },
    onSuccess: (s) => {
      client.setQueryData(detail(s.documentId, s.id).queryKey, s);
      void client.invalidateQueries({ queryKey: list(s.documentId).queryKey });
    },
  });
  useEffect(() => {
    const leave = () => {
      voice.current?.close();
      voice.current = null;
    };
    const resume = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", resume);
    window.addEventListener("pagehide", leave);
    return () => {
      leave();
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", resume);
    };
  }, []);
  useEffect(() => {
    const el = transcript.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, show]);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let alive = true;
    async function refresh() {
      const rows = await media.enumerateDevices().catch(() => []);
      if (alive)
        setDevices(
          rows.filter(
            (d) =>
              d.kind === "audioinput" && d.deviceId && d.deviceId !== "default",
          ),
        );
    }
    void refresh();
    media.addEventListener("devicechange", refresh);
    return () => {
      alive = false;
      media.removeEventListener("devicechange", refresh);
    };
  }, [session, problem]);
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!session) return;
    const timeout = setTimeout(
      () => {
        setElapsed(true);
        if (voice.current) {
          voice.current.close();
          voice.current = null;
          setState((s) => (s === "ending" ? s : "offline"));
        }
      },
      Math.max(0, Date.parse(session.startedAt) + limit - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [session]);
  const busy = state === "connecting" || state === "ending";
  const active =
    state === "listening" || state === "thinking" || state === "speaking";
  const unavailable =
    session &&
    (elapsed ||
      expired(session) ||
      session.revision !== doc?.revision ||
      doc?.status !== "READY");
  async function connect() {
    if (
      !doc ||
      switching ||
      busy ||
      active ||
      voice.current ||
      unavailable ||
      (session && expired(session))
    )
      return;
    setProblem(null);
    setMuted(false);
    let joined = session;
    const connection = new Voice(
      setState,
      (message) => {
        if (message.type === "ready") setTurns(message.turns);
        if (message.type === "turn")
          setTurns((old) => {
            const next = [...old];
            next[message.index] = message.turn;
            return next;
          });
      },
      (message) => {
        setProblem(Error(message));
        voice.current = null;
        if (joined)
          void client
            .fetchQuery(detail(joined.documentId, joined.id))
            .catch(() => {});
      },
      (channel, value) => (channel === "input" ? input : output).set(value),
    );
    voice.current = connection;
    try {
      await connection.open(device);
      if (voice.current !== connection) return;
      const key = doc.id + section;
      if (attempt.current.key !== key)
        attempt.current = { key, clientId: crypto.randomUUID() };
      const row =
        session ??
        (await create.mutateAsync({
          id: doc.id,
          sectionId: section,
          clientId: attempt.current.clientId,
        }));
      if (voice.current !== connection) return;
      if (row.endedAt || expired(row)) {
        connection.close();
        voice.current = null;
        navigate(view(row), { replace: true });
        return;
      }
      joined = row;
      setSession(row);
      connection.join(row);
    } catch (e) {
      connection.close();
      if (voice.current !== connection) return;
      voice.current = null;
      if (e instanceof ApiError && [409, 422].includes(e.status)) {
        setSection("");
        void client.invalidateQueries({ queryKey: documents.queryKey });
        void q.refetch();
      }
      setProblem(e instanceof ApiError ? e : Error(voiceError(e)));
      setState(joined ? "offline" : "idle");
    }
  }
  async function stop() {
    if (!session || busy) return;
    setProblem(null);
    setState("ending");
    try {
      await voice.current?.end();
      voice.current = null;
      end.mutate(session, {
        onSuccess: (r) => navigate(view(r), { replace: true }),
        onError: (e) => {
          if (e instanceof ApiError && [502, 504].includes(e.status)) {
            navigate(
              "/recall/feedback/" + session.documentId + "/" + session.id,
              { replace: true },
            );
            return;
          }
          setProblem(e);
          setState("offline");
        },
      });
    } catch (e) {
      voice.current?.close();
      voice.current = null;
      setProblem(Error(voiceError(e)));
      setState("offline");
    }
  }
  const status =
    muted && state === "listening" ? "Microphone off" : states[state];
  const latest = turns.at(-1);
  const pip = <Pip state={state} input={input} output={output} />;
  const microphone = devices.length > 0 && (
    <label className="rc-device">
      <Mic size={14} />
      <select
        aria-label="Microphone input"
        value={device}
        disabled={busy || switching}
        onChange={async (e) => {
          const id = e.target.value;
          setSwitching(true);
          try {
            await voice.current?.selectDevice(id);
            setDevice(id);
            setProblem(null);
          } catch (err) {
            setProblem(Error(voiceError(err)));
          } finally {
            setSwitching(false);
          }
        }}
      >
        <option value="">System microphone</option>
        {devices.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || "Microphone " + (i + 1)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="rc-workspace">
      <div className={"rc-stage " + (!session ? "rc-setup" : "")}>
        <header>
          <div>
            <AudioLines size={18} />
            <span>{session ? doc?.name : "Voice recall"}</span>
          </div>
          {session ? (
            <Timer start={session.startedAt} />
          ) : (
            <Link to="/recall/history">Session history</Link>
          )}
        </header>
        {!session ? (
          <div className="rc-center">
            {pip}
            <h1>Teach Pip something new</h1>
            <p>
              Explain a topic in your own words. Pip will ask questions along
              the way.
            </p>
            {!ready.length ? (
              <Link to="/learn/documents">
                Prepare a document in your library
              </Link>
            ) : (
              <>
                <div className="rc-config" inert={busy}>
                  <div>
                    <h3>Document</h3>
                    <DocumentSelector
                      docs={ready}
                      selected={doc}
                      onSelect={(d) => {
                        if (!busy) {
                          setSection("");
                          setSelected(d.id);
                        }
                      }}
                    />
                  </div>
                  <label>
                    Topic
                    <select
                      disabled={busy || !options.length}
                      value={section}
                      onChange={(e) => {
                        setSection(e.target.value);
                        setProblem(null);
                      }}
                    >
                      <option value="">
                        {q.isPending ? "Loading topics…" : "Choose a section"}
                      </option>
                      {options.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.path.join(" › ")}
                          {o.pageNumbers.length
                            ? " · p. " + o.pageNumbers.join(", ")
                            : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {q.data && q.data.revision !== doc?.revision ? (
                  <Notice
                    error={Error(
                      "This document changed. Refresh the available topics.",
                    )}
                    retry={() => {
                      setSection("");
                      void client.invalidateQueries({
                        queryKey: documents.queryKey,
                      });
                      void q.refetch();
                    }}
                  />
                ) : q.isError ? (
                  <Notice error={q.error} retry={() => void q.refetch()} />
                ) : (
                  !q.isPending &&
                  !options.length && (
                    <p>
                      No verified topics found. Choose another ready document.
                    </p>
                  )
                )}
                <Button
                  className="rc-start"
                  disabled={
                    busy || switching || !options.some((o) => o.id === section)
                  }
                  onClick={connect}
                >
                  <Mic size={17} />
                  {busy ? "Connecting…" : "Start Session"}
                </Button>
                {microphone}
                <small>
                  Up to 12 minutes · Gemini receives your voice and selected
                  excerpts. SnowCode saves transcripts, not recordings.
                </small>
              </>
            )}
            {problem && <Notice error={problem} />}
          </div>
        ) : (
          <>
            <section className="rc-center">
              <h1>{session.topic}</h1>
              {pip}
              <div className="rc-status" role="status">
                <span className={active && !muted ? "on" : ""} />
                {status}
                {active && !muted && (
                  <div className="rc-meter" aria-hidden="true">
                    <motion.i style={{ scaleX: input }} />
                  </div>
                )}
              </div>
              {state === "ending" ? (
                <p>
                  Saving your transcript and checking it against the selected
                  topic.
                </p>
              ) : unavailable ? (
                <p>
                  This session expired or the document changed. End it for
                  feedback.
                </p>
              ) : !show && latest ? (
                <p className="rc-caption">
                  <b>{latest.role === "student" ? "You" : "Pip"} </b>
                  {latest.text.slice(-250)}
                </p>
              ) : (
                !turns.length &&
                active && <p>Start by explaining the main idea to Pip.</p>
              )}
              {problem && <Notice error={problem} />}
            </section>
            {microphone}
            <footer>
              {state === "offline" && !unavailable ? (
                <Button
                  disabled={busy || switching}
                  className="rc-start"
                  onClick={connect}
                >
                  <RotateCcw size={16} />
                  Reconnect
                </Button>
              ) : (
                <Button
                  aria-label={muted ? "Unmute microphone" : "Mute microphone"}
                  aria-pressed={muted}
                  disabled={!active}
                  onClick={() => {
                    voice.current?.mute(!muted);
                    setMuted(!muted);
                  }}
                >
                  <span>
                    {muted ? <MicOff size={20} /> : <Mic size={20} />}
                  </span>
                  <em>{muted ? "Unmute" : "Mute"}</em>
                </Button>
              )}
              <Button
                aria-label="Transcript"
                aria-expanded={show}
                onClick={() => setShow(!show)}
              >
                <TextAlignStart size={19} />
                <em>Transcript</em>
              </Button>
              <Button disabled={busy} className="rc-end" onClick={stop}>
                <PhoneOff size={17} />
                End Session
              </Button>
            </footer>
          </>
        )}
      </div>
      {session && show && (
        <aside className="rc-transcript">
          <header>
            <h2>Transcript</h2>
            <button
              aria-label="Close transcript"
              onClick={() => setShow(false)}
            >
              <X size={18} />
            </button>
          </header>
          <div ref={transcript}>
            {!turns.length && <p>Waiting for transcribed speech…</p>}
            {turns.map((t, i) => (
              <p key={i}>
                <strong>
                  {t.role === "student" ? "You" : "Pip"}
                  {t.partial ? " · partial" : ""}
                  {t.timestamp && (
                    <time>
                      {clock(
                        Date.parse(t.timestamp) - Date.parse(session.startedAt),
                      )}
                    </time>
                  )}
                </strong>
                {t.text}
              </p>
            ))}
          </div>
        </aside>
      )}
    </div>
  );
}
