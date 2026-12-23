import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.techinshit.xdownloader",
  appName: "XDownloader",
  webDir: "dist",
  android: {
    // The app never loads remote content in the WebView: x.com requests go
    // through CapacitorHttp so cookies never land in a WebView profile.
    allowMixedContent: false,
    backgroundColor: "#f3efe6",
  },
  server: {
    androidScheme: "https",
  },
};

export default config;
