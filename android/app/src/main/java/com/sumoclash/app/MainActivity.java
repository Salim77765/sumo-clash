package com.sumoclash.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final int REQ_LOCAL_NETWORK = 1001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        requestLocalNetworkPermission();
    }

    // Android 17 (API 37) blocks local network access by default; the game
    // server is reached over the LAN, so request the runtime permission.
    private void requestLocalNetworkPermission() {
        if (Build.VERSION.SDK_INT >= 37
                && checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK)
                        != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(
                    new String[] { Manifest.permission.ACCESS_LOCAL_NETWORK },
                    REQ_LOCAL_NETWORK);
        }
    }
}
