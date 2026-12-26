package com.example.documentviewer;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewParent;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

import java.util.Locale;

/**
 * Edge-to-edge: WebView digambar sampai ke belakang status bar dan navigation bar.
 * Ukuran area aman dikirim ke CSS lewat variabel --safe-area-inset-*.
 */
public class MainActivity extends BridgeActivity {

    private Insets safeArea = Insets.NONE;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);

        // Ikon navigasi gelap baru didukung sejak Android 8.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            window.setNavigationBarColor(Color.TRANSPARENT);
        }
        // Izinkan konten memakai area poni / punch-hole.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams params = window.getAttributes();
            params.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(params);
        }
        // Matikan lapisan abu-abu otomatis dari sistem.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setStatusBarContrastEnforced(false);
            window.setNavigationBarContrastEnforced(false);
        }

        View decor = window.getDecorView();

        // Pastikan tidak ada pembungkus WebView yang menambah padding sendiri.
        ViewParent parent = getBridge().getWebView().getParent();
        while (parent instanceof View && parent != decor) {
            ((View) parent).setFitsSystemWindows(false);
            parent = parent.getParent();
        }

        ViewCompat.setOnApplyWindowInsetsListener(decor, (view, insets) -> {
            safeArea = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            sendSafeArea();
            return ViewCompat.onApplyWindowInsets(view, insets);
        });

        // Insets bisa datang sebelum halaman siap, jadi kirim ulang setelah halaman dimuat.
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView webView) {
                sendSafeArea();
            }
        });

        ViewCompat.requestApplyInsets(decor);
    }

    private void sendSafeArea() {
        float density = getResources().getDisplayMetrics().density;
        String script = String.format(Locale.US,
            "(function(s){" +
            "s.setProperty('--safe-area-inset-top','%.2fpx');" +
            "s.setProperty('--safe-area-inset-right','%.2fpx');" +
            "s.setProperty('--safe-area-inset-bottom','%.2fpx');" +
            "s.setProperty('--safe-area-inset-left','%.2fpx');" +
            "})(document.documentElement.style);",
            safeArea.top / density,
            safeArea.right / density,
            safeArea.bottom / density,
            safeArea.left / density);

        WebView webView = getBridge().getWebView();
        webView.post(() -> webView.evaluateJavascript(script, null));
    }
}
