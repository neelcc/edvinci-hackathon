export type PickerConfig = {
  token: string;
  apiKey: string;
  appId: string;
  mimeTypes: string;
};
type Picker = {
  DocsView: new () => {
    setMimeTypes(types: string): void;
    setMode(mode: string): void;
  };
  PickerBuilder: new () => {
    addView(view: InstanceType<Picker["DocsView"]>): void;
    enableFeature(feature: string): void;
    setOAuthToken(token: string): void;
    setDeveloperKey(key: string): void;
    setAppId(id: string): void;
    setOrigin(origin: string): void;
    setSelectableMimeTypes(types: string): void;
    setMaxItems(max: number): void;
    setCallback(
      callback: (data: { action: string; docs?: { id: string }[] }) => void,
    ): void;
    build(): { setVisible(visible: boolean): void };
  };
  DocsViewMode: { LIST: string };
  Action: { PICKED: string; CANCEL: string };
  Feature: { MULTISELECT_ENABLED: string };
};

const browser = window as Window & {
  gapi?: {
    load(
      name: string,
      options: {
        callback(): void;
        onerror(): void;
        timeout: number;
        ontimeout(): void;
      },
    ): void;
  };
  google?: { picker: Picker };
};

let loadingPicker: Promise<Picker> | undefined;

function loadPicker() {
  loadingPicker ??= new Promise<Picker>((resolve, reject) => {
    const fail = () => reject(new Error("Google Picker could not load."));
    const load = () =>
      browser.gapi?.load("picker", {
        callback: () =>
          browser.google?.picker ? resolve(browser.google.picker) : fail(),
        onerror: fail,
        ontimeout: fail,
        timeout: 10_000,
      });
    if (browser.gapi) return load();
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.onload = load;
    script.onerror = fail;
    document.head.append(script);
  }).catch((error) => {
    loadingPicker = undefined;
    throw error;
  });
  return loadingPicker;
}

export async function pickFiles(config: PickerConfig, signal: AbortSignal) {
  const picker = await loadPicker();
  signal.throwIfAborted();
  const view = new picker.DocsView();
  view.setMimeTypes(config.mimeTypes);
  view.setMode(picker.DocsViewMode.LIST);
  const builder = new picker.PickerBuilder();
  builder.addView(view);
  builder.enableFeature(picker.Feature.MULTISELECT_ENABLED);
  builder.setOAuthToken(config.token);
  builder.setDeveloperKey(config.apiKey);
  builder.setAppId(config.appId);
  builder.setOrigin(location.origin);
  builder.setSelectableMimeTypes(config.mimeTypes);
  builder.setMaxItems(50);
  const picked = await new Promise<string[]>((resolve, reject) => {
    builder.setCallback(({ action, docs }) => {
      if (action === picker.Action.PICKED || action === picker.Action.CANCEL)
        signal.removeEventListener("abort", abort);
      if (action === picker.Action.PICKED)
        resolve(docs?.map(({ id }) => id) ?? []);
      if (action === picker.Action.CANCEL) resolve([]);
    });
    const dialog = builder.build();
    const abort = () => {
      dialog.setVisible(false);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    dialog.setVisible(true);
  });
  return picked;
}
