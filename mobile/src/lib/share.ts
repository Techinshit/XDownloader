import { App } from "@capacitor/app";
import { Capacitor, registerPlugin } from "@capacitor/core";

type ShareReceiverPlugin = {
  getSharedText(): Promise<{ text?: string }>;
};

const ShareReceiver = registerPlugin<ShareReceiverPlugin>("ShareReceiver");

/** Reads and clears text sent to the app via Android's share sheet. */
export async function consumeSharedText(): Promise<string> {
  if (!Capacitor.isNativePlatform()) return "";
  try {
    const result = await ShareReceiver.getSharedText();
    return (result.text ?? "").trim();
  } catch {
    return "";
  }
}

/** Calls `callback` whenever the app returns to the foreground. */
export function onAppActive(callback: () => void): () => void {
  if (!Capacitor.isNativePlatform()) return () => {};
  let removed = false;
  let handle: { remove: () => Promise<void> } | null = null;
  void App.addListener("appStateChange", (state) => {
    if (state.isActive) callback();
  }).then((listener) => {
    if (removed) void listener.remove();
    else handle = listener;
  });
  return () => {
    removed = true;
    void handle?.remove();
  };
}
