package com.techinshit.xdownloader;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Receives links shared to XDownloader from Android's share sheet and exposes
 * the pending text to the web app through {@code getSharedText}.
 */
@CapacitorPlugin(name = "ShareReceiver")
public class ShareReceiverPlugin extends Plugin {

    private String pendingText = "";

    @Override
    public void load() {
        super.load();
        capture(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        capture(intent);
    }

    private void capture(Intent intent) {
        if (intent == null) {
            return;
        }
        String action = intent.getAction();
        if (Intent.ACTION_SEND.equals(action)) {
            String type = intent.getType();
            if (type != null && type.startsWith("text/")) {
                String text = intent.getStringExtra(Intent.EXTRA_TEXT);
                if (text != null && !text.trim().isEmpty()) {
                    pendingText = text.trim();
                }
            }
        } else if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            if (data != null && isXHost(data.getHost())) {
                pendingText = data.toString();
            }
        }
    }

    private static boolean isXHost(String host) {
        if (host == null) {
            return false;
        }
        String lower = host.toLowerCase();
        return (
            lower.equals("x.com") ||
            lower.equals("www.x.com") ||
            lower.equals("mobile.x.com") ||
            lower.equals("twitter.com") ||
            lower.equals("www.twitter.com") ||
            lower.equals("mobile.twitter.com") ||
            lower.equals("t.co")
        );
    }

    @PluginMethod
    public void getSharedText(PluginCall call) {
        JSObject result = new JSObject();
        result.put("text", pendingText);
        pendingText = "";
        call.resolve(result);
    }
}
