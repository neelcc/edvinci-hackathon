import {
  motion,
  type MotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import { memo } from "react";
import type { VoiceState } from "./data";

export const Pip = memo(function Pip({
  state,
  input,
  output,
}: {
  state: VoiceState;
  input: MotionValue<number>;
  output: MotionValue<number>;
}) {
  const reduce = useReducedMotion();
  const mouth = useTransform(output, [0, 0.15, 1], [0.19, 0.62, 1.4]);
  const nod = useTransform(output, [0, 1], [0, 4]);
  const lift = useTransform(input, [0, 1], [0, -7]);
  const pulse = useTransform(input, [0, 1], [1, 1.13]);
  const speaking = state === "speaking",
    thinking = state === "thinking",
    listening = state === "listening";
  return (
    <svg viewBox="0 0 360 300" aria-hidden="true" className={"pip " + state}>
      <defs>
        <radialGradient id="pip-coat" cx=".36" cy=".24" r=".74">
          <stop stopColor="#faf8ff" />
          <stop offset=".62" stopColor="#e4deff" />
          <stop offset="1" stopColor="#a99ce8" />
        </radialGradient>
        <linearGradient id="pip-glass" x2="0" y2="1">
          <stop stopColor="#383052" />
          <stop offset="1" stopColor="#201e34" />
        </linearGradient>
      </defs>
      <g fill="none" stroke="#c1b4ff" strokeOpacity=".13">
        <motion.circle
          cx="180"
          cy="148"
          r="131"
          style={{ scale: listening && !reduce ? pulse : 1 }}
        />
        <circle cx="180" cy="148" r="112" strokeDasharray="2 7" />
      </g>
      <g className="rc-stars" fill="#d5caff">
        <path d="M57 67q1 11 10 12-9 1-10 12-1-11-10-12 9-1 10-12m238 124q1 9 9 10-8 1-9 10-1-9-9-10 8-1 9-10" />
        <circle cx="86" cy="230" r="2.6" />
        <circle cx="285" cy="64" r="3" fill="#f3ca98" />
        <circle cx="37" cy="157" r="2" />
      </g>
      {thinking && (
        <g fill="#ddceff">
          {[0, 1, 2].map((i) => (
            <motion.circle
              key={i}
              cx={257 + i * 16}
              cy={84 - i * 9}
              r={4 + i}
              animate={{ opacity: reduce ? 1 : [0.35, 1, 0.35] }}
              transition={{ duration: 1.2, delay: i * 0.17, repeat: Infinity }}
            />
          ))}
        </g>
      )}
      <ellipse cx="180" cy="264" rx="53" ry="7" fill="#0b0a16" opacity=".55" />
      <motion.g
        animate={{
          rotate: thinking ? -9 : listening ? 4 : 0,
          scale: listening ? 1.035 : 1,
        }}
        transition={{ type: "spring", stiffness: 135, damping: 16 }}
      >
        <motion.g
          style={{ y: reduce ? 0 : listening ? lift : speaking ? nod : 0 }}
        >
          <g className="pip-body">
            <path
              d="M141 199 Q119 247 153 247 H207 Q241 247 219 199"
              fill="url(#pip-coat)"
            />
            <path
              d="M153 232 Q180 239 207 232"
              stroke="#8e81c3"
              strokeWidth="5"
              fill="none"
            />
            <path
              d="M180 229l3 6 6 1-5 4 1 6-5-3-5 3 1-6-5-4 6-1z"
              fill="#ffcb92"
            />
            <path
              d="M179 90q-2-28 16-42"
              fill="none"
              stroke="#bdb1fc"
              strokeWidth="6"
              strokeLinecap="round"
            />
            <circle
              cx="198"
              cy="44"
              r="11"
              fill={listening ? "#94edce" : "#ffc78e"}
            />
            <path
              d="M121 197q-34 3-37 27t45-4m110-23q34 3 37 27t-45-4"
              fill="url(#pip-coat)"
            />
            <path
              d="M92 161c0-53 34-87 88-87s88 34 88 87c0 50-25 71-88 71s-88-21-88-71"
              fill="url(#pip-coat)"
            />
            <path
              d="M106 158c0-36 31-51 74-51s74 15 74 51c0 34-24 46-74 46s-74-12-74-46"
              fill="url(#pip-glass)"
              stroke="#9286c9"
              strokeWidth="3"
            />
            <path
              d="M91 150 C89 43 271 43 269 150"
              stroke="#a395df"
              fill="none"
              strokeWidth="8"
            />
            {[79, 261].map((x) => (
              <g key={x}>
                <rect
                  x={x}
                  y="134"
                  width="20"
                  height="48"
                  rx="10"
                  fill="#9586ce"
                />
                <rect
                  x={x + 3}
                  y="135"
                  width="14"
                  height="42"
                  rx="7"
                  fill="#dbd1ff"
                />
                <rect
                  x={x + 7}
                  y="147"
                  width="6"
                  height="18"
                  rx="3"
                  fill={listening ? "#6dceaf" : "#aa98ed"}
                />
              </g>
            ))}
            <g fill="#efeaff" className="pip-eyes">
              {[146, 214].map((x) => (
                <rect
                  key={x}
                  x={x - 7}
                  y={thinking && x === 146 ? 130 : 136}
                  width="14"
                  height={listening ? 27 : 23}
                  rx="7"
                />
              ))}
            </g>
            <path
              d="M127 170h12m82 0h12"
              stroke="#faadbe"
              strokeWidth="6"
              strokeLinecap="round"
              opacity=".8"
            />
            {speaking ? (
              <motion.ellipse
                style={{ scaleY: reduce ? 1 : mouth }}
                className="pip-mouth"
                cx="180"
                cy="174"
                rx="10"
                ry="8"
                fill="#eedcff"
              />
            ) : thinking ? (
              <circle cx="180" cy="174" r="4" fill="#eee6ff" />
            ) : (
              <path
                d={state === "offline" ? "M172 174h16" : "M170 170q10 11 20 0"}
                stroke="#eee6ff"
                strokeWidth="4"
                strokeLinecap="round"
                fill="none"
              />
            )}
          </g>
        </motion.g>
      </motion.g>
    </svg>
  );
});
