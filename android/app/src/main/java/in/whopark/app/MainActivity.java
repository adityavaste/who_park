package in.whopark.app;

import android.Manifest;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.widget.Toast;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static boolean hasSyncedThisSession = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        CookieManager.getInstance().setAcceptCookie(true);

        requestAllRequiredPermissions();

        if (this.bridge != null && this.bridge.getWebView() != null) {
            // 1. Grant Camera & Microphone access for QR Scanner & WebRTC calls
            this.bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    runOnUiThread(() -> request.grant(request.getResources()));
                }
            });

            // 2. JavaScript bridge to receive Base64 sticker files from WebView
            this.bridge.getWebView().addJavascriptInterface(new Object() {
                @JavascriptInterface
                public void saveBase64File(String base64Data, String fileName, String mimeType) {
                    saveFileToDownloads(base64Data, fileName, mimeType);
                }
            }, "AndroidDownloader");

            // 3. Handle blob:, data:, and https: sticker downloads
            this.bridge.getWebView().setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
                if (url.startsWith("data:")) {
                    saveFileToDownloads(url, "whopark-sticker.png", mimetype != null ? mimetype : "image/png");
                } else if (url.startsWith("blob:")) {
                    String js = "(async function() {" +
                            "  try {" +
                            "    const res = await fetch('" + url + "');" +
                            "    const blob = await res.blob();" +
                            "    const reader = new FileReader();" +
                            "    reader.onloadend = function() {" +
                            "      window.AndroidDownloader.saveBase64File(reader.result, 'whopark-sticker.png', blob.type || 'image/png');" +
                            "    };" +
                            "    reader.readAsDataURL(blob);" +
                            "  } catch (e) { console.error(e); }" +
                            "})()";
                    this.bridge.getWebView().evaluateJavascript(js, null);
                } else {
                    try {
                        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                        startActivity(intent);
                    } catch (Exception e) {
                        showToast("Unable to open download link");
                    }
                }
            });
        }
    }

    private void requestAllRequiredPermissions() {
        List<String> needed = new ArrayList<>();

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.CAMERA);
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.POST_NOTIFICATIONS);
            }
        }

        if (!needed.isEmpty()) {
            ActivityCompat.requestPermissions(
                    this,
                    needed.toArray(new String[0]),
                    1001
            );
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        AlarmSoundHelper.stopAlarm();
        new Handler(Looper.getMainLooper()).postDelayed(this::syncNativeFcmTokenToServer, 2000);
    }

    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    public void onStop() {
        super.onStop();
        CookieManager.getInstance().flush();
    }

    private void showToast(String msg) {
        new Handler(Looper.getMainLooper()).post(() ->
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show()
        );
    }

    private void saveFileToDownloads(String dataUrl, String defaultFileName, String mimeType) {
        try {
            String base64 = dataUrl.contains(",") ? dataUrl.substring(dataUrl.indexOf(",") + 1) : dataUrl;
            byte[] fileBytes = Base64.decode(base64, Base64.DEFAULT);
            String fileName = "WHO_PARK_Sticker_" + System.currentTimeMillis() + ".png";

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);

                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri != null) {
                    try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                        if (os != null) {
                            os.write(fileBytes);
                        }
                    }
                    showToast("Sticker saved to Downloads: " + fileName);
                }
            } else {
                File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                File outFile = new File(downloadsDir, fileName);
                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(fileBytes);
                }
                showToast("Sticker saved to Downloads: " + fileName);
            }
        } catch (Exception e) {
            showToast("Failed to save sticker: " + e.getMessage());
        }
    }

    private void syncNativeFcmTokenToServer() {
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (!task.isSuccessful() || task.getResult() == null) {
                return;
            }

            String fcmToken = task.getResult();

            new Thread(() -> {
                try {
                    CookieManager cm = CookieManager.getInstance();
                    cm.flush();
                    String cookies = cm.getCookie("https://app.whopark.in");
                    if (cookies == null || cookies.isEmpty()) {
                        cookies = cm.getCookie("https://www.app.whopark.in");
                    }

                    if (cookies == null || cookies.isEmpty()) {
                        return;
                    }

                    int code = postToken("https://app.whopark.in/api/push/subscribe", cookies, fcmToken);
                    if (code == 307 || code == 308 || code == 301 || code == 302) {
                        code = postToken("https://www.app.whopark.in/api/push/subscribe", cookies, fcmToken);
                    }

                    if (code == 200 && !hasSyncedThisSession) {
                        hasSyncedThisSession = true;
                        showToast("WHO PARK: Background Push Active!");
                    }
                } catch (Exception ignored) {
                }
            }).start();
        });
    }

    private int postToken(String endpointUrl, String cookies, String fcmToken) throws Exception {
        URL url = new URL(endpointUrl);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setRequestMethod("POST");
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setRequestProperty("Cookie", cookies);
        conn.setDoOutput(true);

        String jsonBody = "{\"fcmToken\":\"" + fcmToken + "\"}";
        try (OutputStream os = conn.getOutputStream()) {
            os.write(jsonBody.getBytes(StandardCharsets.UTF_8));
        }
        int responseCode = conn.getResponseCode();
        conn.disconnect();
        return responseCode;
    }
}