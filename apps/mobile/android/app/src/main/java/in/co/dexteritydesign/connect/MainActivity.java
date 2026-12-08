package in.co.dexteritydesign.connect;

import android.os.Bundle;

import androidx.activity.OnBackPressedCallback;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(DexNativePlugin.class);
        super.onCreate(savedInstanceState);
        // debug builds only: the WebView can be inspected (chrome://inspect, the emulator walks)
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) android.webkit.WebView.setWebContentsDebuggingEnabled(true);
        // Back (button or gesture) goes to the page, which closes what is open or steps back
        // (apps/mobile/src/back.ts) and asks for moveToBack on the first screen
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (bridge != null) bridge.triggerWindowJSEvent("dexback");
                else moveTaskToBack(true);
            }
        });
    }
}
