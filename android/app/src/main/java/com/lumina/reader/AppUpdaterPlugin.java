package com.lumina.reader;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;

import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;

/**
 * Native half of the in-app updater.
 *
 * The web side finds the newest GitHub Release and passes its APK URL here.
 * This plugin downloads it with DownloadManager (which survives the app being
 * backgrounded and shows its own progress notification) and then opens the
 * system installer through the existing FileProvider.
 *
 * Android never installs silently: the user confirms in the system installer.
 * Because the APK replaces the installed app only when it is signed with the
 * same key and has a higher versionCode, local data is preserved.
 */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {

    private static final String APK_MIME = "application/vnd.android.package-archive";
    private static final String APK_FILE_NAME = "naon-update.apk";

    /** Completion receiver for the download started in this session. */
    private BroadcastReceiver downloadReceiver;

    @PluginMethod
    public void getVersion(PluginCall call) {
        try {
            Context context = getContext();
            PackageInfo info = context.getPackageManager()
                .getPackageInfo(context.getPackageName(), 0);
            JSObject result = new JSObject();
            result.put("versionName", info.versionName == null ? "0" : info.versionName);
            result.put(
                "versionCode",
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode()
                    : info.versionCode
            );
            // Debug builds are signed with the machine's debug key, so they
            // cannot be replaced by the release-signed APK. The Settings UI
            // uses this flag to show the one-time migration guide.
            result.put(
                "debuggable",
                (context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0
            );
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not read the installed version.", error);
        }
    }

    /** Whether Android lets this app start the package installer. */
    @PluginMethod
    public void canInstall(PluginCall call) {
        boolean allowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            allowed = getContext().getPackageManager().canRequestPackageInstalls();
        }
        JSObject result = new JSObject();
        result.put("allowed", allowed);
        call.resolve(result);
    }

    /** Opens the "Install unknown apps" screen for Naon. */
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        }
        call.resolve();
    }

    /** Downloads the APK and opens the installer once it is complete. */
    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("Missing APK URL.");
            return;
        }

        Context context = getContext();
        try {
            File destination = new File(
                context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS),
                APK_FILE_NAME
            );
            // DownloadManager refuses to start when the target already exists.
            if (destination.exists()) destination.delete();

            DownloadManager manager =
                (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) {
                call.reject("Downloads are unavailable on this device.");
                return;
            }

            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url))
                .setMimeType(APK_MIME)
                .setTitle("Naon update")
                .setDescription("Downloading the new version…")
                .setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED
                )
                .setDestinationInExternalFilesDir(
                    context,
                    Environment.DIRECTORY_DOWNLOADS,
                    APK_FILE_NAME
                );

            long downloadId = manager.enqueue(request);
            listenForCompletion(context, downloadId);
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not start the update download.", error);
        }
    }

    private void listenForCompletion(Context context, long downloadId) {
        stopListening();
        downloadReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context receiverContext, Intent intent) {
                long completedId = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                if (completedId != downloadId) return;
                boolean succeeded = isDownloadSuccessful(receiverContext, downloadId);
                stopListening();
                if (succeeded) launchInstaller(receiverContext);
            }
        };
        // DownloadManager is another app, so the receiver must be exported.
        ContextCompat.registerReceiver(
            context,
            downloadReceiver,
            new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE),
            ContextCompat.RECEIVER_EXPORTED
        );
    }

    private boolean isDownloadSuccessful(Context context, long downloadId) {
        DownloadManager manager =
            (DownloadManager) context.getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) return false;
        try (Cursor cursor = manager.query(new DownloadManager.Query().setFilterById(downloadId))) {
            if (cursor == null || !cursor.moveToFirst()) return false;
            int status = cursor.getInt(
                cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)
            );
            return status == DownloadManager.STATUS_SUCCESSFUL;
        }
    }

    private void launchInstaller(Context context) {
        File apk = new File(
            context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS),
            APK_FILE_NAME
        );
        if (!apk.exists()) return;

        Uri uri = FileProvider.getUriForFile(
            context,
            context.getPackageName() + ".fileprovider",
            apk
        );
        Intent intent = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, APK_MIME)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
    }

    private void stopListening() {
        if (downloadReceiver == null) return;
        try {
            getContext().unregisterReceiver(downloadReceiver);
        } catch (IllegalArgumentException ignored) {
            // Already unregistered (e.g. the download completed twice).
        }
        downloadReceiver = null;
    }

    @Override
    protected void handleOnDestroy() {
        stopListening();
        super.handleOnDestroy();
    }
}
