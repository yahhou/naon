package com.lumina.reader;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Android half of the word reminders.
 *
 * Capacitor's LocalNotifications plugin routes every notification action
 * through the Activity, so a button on a reminder would always launch the app.
 * This service builds the reminder itself and handles its action in a
 * BroadcastReceiver: "わかった" acknowledges the word and arms the next
 * reminder 10 minutes later, entirely in the background.
 *
 * The web side owns the wording and the enabled flag; this class owns the
 * scheduling so the chain survives without any JS running.
 */
public final class WordReminderService {

    public static final String ACTION_FIRE = "com.lumina.reader.reminders.FIRE";
    public static final String ACTION_ACK = "com.lumina.reader.reminders.ACK";
    public static final String ACTION_FORGOT = "com.lumina.reader.reminders.FORGOT";
    public static final String ACTION_DISMISS = "com.lumina.reader.reminders.DISMISS";

    /** Extra read by MainActivity when a reminder opens the app. */
    public static final String EXTRA_VOCABULARY_ID = "naonVocabularyId";

    /** Same slot the previous (plugin-based) build used — one reminder at a time. */
    static final int NOTIFICATION_ID = 41800;
    static final long DELAY_MS = 10 * 60 * 1000L;

    private static final String PREFS = "naon_word_reminders";
    private static final String KEY_ENABLED = "enabled";
    private static final String KEY_WORDS = "words";
    /** vocabularyId → last time it was reminded, so the pool rotates fairly. */
    private static final String KEY_SHOWN_AT = "shownAt";
    /** Word currently on screen; skipped so the same word never repeats back to back. */
    private static final String KEY_LAST_ID = "lastId";
    private static final String KEY_NEXT_AT = "nextAt";
    private static final String KEY_OPEN_WORD = "openWord";
    /** "わかった" taps waiting to be written to the Training data. */
    private static final String KEY_ACKS = "acks";
    private static final int MAX_ACKNOWLEDGED = 200;

    private static final String CHANNEL_ID = "naon-word-reminders";

    private static final int REQUEST_FIRE = 41801;
    private static final int REQUEST_OPEN = 41802;
    private static final int REQUEST_ACK = 41803;
    private static final int REQUEST_FORGOT = 41805;
    private static final int REQUEST_DISMISS = 41804;

    private WordReminderService() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static int pendingFlags() {
        return PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
    }

    private static JSONArray parseArray(String raw) {
        try {
            return new JSONArray(raw == null ? "[]" : raw);
        } catch (JSONException error) {
            return new JSONArray();
        }
    }

    private static JSONObject parseObject(String raw) {
        try {
            return new JSONObject(raw == null ? "{}" : raw);
        } catch (JSONException error) {
            return new JSONObject();
        }
    }

    private static JSONArray words(SharedPreferences prefs) {
        return parseArray(prefs.getString(KEY_WORDS, "[]"));
    }

    /**
     * Stores the word pool and the enabled flag. A reminder that is already
     * armed keeps its due time, so editing a word never pushes it back.
     */
    public static void configure(Context context, boolean enabled, JSONArray wordList) {
        SharedPreferences prefs = prefs(context);
        SharedPreferences.Editor editor = prefs.edit().putBoolean(KEY_ENABLED, enabled);
        if (wordList != null) editor.putString(KEY_WORDS, wordList.toString());
        editor.apply();

        if (!enabled) {
            cancel(context);
            return;
        }
        ensureChannel(context);
        if (prefs.getLong(KEY_NEXT_AT, 0L) <= System.currentTimeMillis()) {
            scheduleNext(context);
        }
    }

    /** Arms the single next reminder 10 minutes from now. */
    public static void scheduleNext(Context context) {
        SharedPreferences prefs = prefs(context);
        if (!prefs.getBoolean(KEY_ENABLED, false)) return;
        if (words(prefs).length() == 0) return;

        AlarmManager alarmManager =
            (AlarmManager) context.getApplicationContext().getSystemService(Context.ALARM_SERVICE);
        if (alarmManager == null) return;

        long at = System.currentTimeMillis() + DELAY_MS;
        Intent intent = new Intent(context, WordReminderReceiver.class).setAction(ACTION_FIRE);
        PendingIntent pending = PendingIntent.getBroadcast(context, REQUEST_FIRE, intent, pendingFlags());
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
                // Exact alarms not allowed (Android 14+ default): closest
                // available timing that still runs in Doze.
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
            } else {
                alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
            }
        } catch (SecurityException error) {
            alarmManager.set(AlarmManager.RTC_WAKEUP, at, pending);
        }
        prefs.edit().putLong(KEY_NEXT_AT, at).apply();
    }

    /** Stops the chain and removes the visible reminder. */
    public static void cancel(Context context) {
        SharedPreferences prefs = prefs(context);
        prefs.edit().putLong(KEY_NEXT_AT, 0L).apply();

        AlarmManager alarmManager =
            (AlarmManager) context.getApplicationContext().getSystemService(Context.ALARM_SERVICE);
        if (alarmManager != null) {
            Intent intent = new Intent(context, WordReminderReceiver.class).setAction(ACTION_FIRE);
            PendingIntent pending = PendingIntent.getBroadcast(context, REQUEST_FIRE, intent, pendingFlags());
            alarmManager.cancel(pending);
            pending.cancel();
        }
        NotificationManagerCompat.from(context.getApplicationContext()).cancel(NOTIFICATION_ID);
    }

    /**
     * Alarm fired: shows the word that was reminded longest ago (a word that
     * was never reminded yet wins), so every saved word comes around before
     * any word repeats and a newly added word is shown first.
     */
    public static void fire(Context context) {
        SharedPreferences prefs = prefs(context);
        if (!prefs.getBoolean(KEY_ENABLED, false)) return;

        JSONArray words = words(prefs);
        if (words.length() == 0) return;

        JSONObject shownAt = parseObject(prefs.getString(KEY_SHOWN_AT, "{}"));
        String lastId = prefs.getString(KEY_LAST_ID, "");
        JSONObject word = null;
        String vocabularyId = "";
        long oldest = Long.MAX_VALUE;

        for (int i = 0; i < words.length(); i++) {
            JSONObject candidate = words.optJSONObject(i);
            if (candidate == null) continue;
            String id = candidate.optString("id", "");
            // Never show the word that is on screen right now a second time.
            if (id.isEmpty() || id.equals(lastId)) continue;
            // 0 = never reminded: outranks every repeat, so new words surface.
            long at = shownAt.optLong(id, 0L);
            if (word == null || at < oldest) {
                word = candidate;
                vocabularyId = id;
                oldest = at;
            }
        }
        if (word == null) {
            // Single-word pool: the only word is the one just shown.
            word = words.optJSONObject(0);
            if (word == null) return;
            vocabularyId = word.optString("id", "");
        }

        String label = word.optString("label", "");
        long now = System.currentTimeMillis();
        // Keep only ids that are still in the pool, with the shown one stamped.
        JSONObject nextShown = new JSONObject();
        for (int i = 0; i < words.length(); i++) {
            JSONObject candidate = words.optJSONObject(i);
            if (candidate == null) continue;
            String id = candidate.optString("id", "");
            if (id.isEmpty()) continue;
            try {
                nextShown.put(id, id.equals(vocabularyId) ? now : shownAt.optLong(id, 0L));
            } catch (JSONException ignored) {
                // A malformed id only costs that word its rotation slot.
            }
        }

        // commit(), not apply(): the receiver's process is often killed right
        // after this returns, and a queued apply() would be dropped — restoring
        // the old rotation and repeating the same few words.
        prefs
            .edit()
            .putString(KEY_SHOWN_AT, nextShown.toString())
            .putString(KEY_LAST_ID, vocabularyId)
            .putLong(KEY_NEXT_AT, 0L)
            .commit();

        ensureChannel(context);
        show(context, label, vocabularyId);
    }

    /**
     * "わかった" pressed: the word counts as confirmed, is queued for the
     * Training data (the app writes it as a "remembered" answer the next time
     * it runs) and the next reminder is queued 10 minutes later. The Activity
     * is never started, so the app stays closed.
     */
    public static void acknowledge(Context context, String vocabularyId) {
        recordAnswer(context, vocabularyId, "remembered");
        finishReminder(context);
    }

    /**
     * "まだ" pressed: the word could not be recalled, so it is queued as a
     * "forgotten" Training answer (the app writes it the next time it runs).
     * Forgetting also makes the word due again, which keeps it in the
     * reminder rotation. The Activity is never started.
     */
    public static void forget(Context context, String vocabularyId) {
        recordAnswer(context, vocabularyId, "forgotten");
        finishReminder(context);
    }

    /** Clears the visible reminder and arms the next one. */
    private static void finishReminder(Context context) {
        NotificationManagerCompat.from(context.getApplicationContext()).cancel(NOTIFICATION_ID);
        scheduleNext(context);
    }

    /**
     * Reminder swiped away: it still moves the chain on, but no Training
     * answer is recorded — a dismiss is not the same as "I knew it".
     */
    public static void dismiss(Context context) {
        NotificationManagerCompat.from(context.getApplicationContext()).cancel(NOTIFICATION_ID);
        scheduleNext(context);
    }

    private static void recordAnswer(Context context, String vocabularyId, String result) {
        if (vocabularyId == null || vocabularyId.isEmpty()) return;
        SharedPreferences prefs = prefs(context);
        JSONArray queue = parseArray(prefs.getString(KEY_ACKS, "[]"));
        try {
            queue.put(
                new JSONObject()
                    .put("vocabularyId", vocabularyId)
                    .put("at", System.currentTimeMillis())
                    .put("result", result)
            );
        } catch (JSONException error) {
            return;
        }

        // Keep only the newest entries: the app normally drains this within
        // minutes, the cap just stops an abandoned queue from growing forever.
        JSONArray trimmed = new JSONArray();
        for (int i = Math.max(0, queue.length() - MAX_ACKNOWLEDGED); i < queue.length(); i++) {
            trimmed.put(queue.opt(i));
        }
        // Same reason as the rotation state above: this write must survive the
        // receiver's process going away, or the tap is lost.
        prefs.edit().putString(KEY_ACKS, trimmed.toString()).commit();
    }

    /**
     * Hands the app everything the user did on the notification while it was
     * closed, and clears it: the word whose reminder was opened, plus every
     * answered word with the time of the tap and the answer itself
     * ("remembered" for "わかった", "forgotten" for "まだ").
     */
    public static JSONObject consumePending(Context context) {
        SharedPreferences prefs = prefs(context);
        try {
            JSONObject payload = new JSONObject();
            String openWord = prefs.getString(KEY_OPEN_WORD, null);
            if (openWord != null && !openWord.isEmpty()) {
                payload.put("vocabularyId", openWord);
            }
            payload.put("acknowledged", parseArray(prefs.getString(KEY_ACKS, "[]")));
            prefs.edit().remove(KEY_OPEN_WORD).remove(KEY_ACKS).apply();
            return payload;
        } catch (JSONException error) {
            return new JSONObject();
        }
    }

    private static void show(Context context, String label, String vocabularyId) {
        Context app = context.getApplicationContext();
        String title = "Naon · Quick recall";
        // Keep the body to just the word: short enough to read at a glance.
        String body = label;

        Intent open = new Intent(context, MainActivity.class)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_VOCABULARY_ID, vocabularyId);
        PendingIntent openIntent = PendingIntent.getActivity(context, REQUEST_OPEN, open, pendingFlags());

        Intent ack = new Intent(context, WordReminderReceiver.class)
            .setAction(ACTION_ACK)
            .putExtra(EXTRA_VOCABULARY_ID, vocabularyId);
        PendingIntent ackIntent = PendingIntent.getBroadcast(context, REQUEST_ACK, ack, pendingFlags());

        Intent forgot = new Intent(context, WordReminderReceiver.class)
            .setAction(ACTION_FORGOT)
            .putExtra(EXTRA_VOCABULARY_ID, vocabularyId);
        PendingIntent forgotIntent =
            PendingIntent.getBroadcast(context, REQUEST_FORGOT, forgot, pendingFlags());

        Intent dismiss = new Intent(context, WordReminderReceiver.class).setAction(ACTION_DISMISS);
        PendingIntent dismissIntent =
            PendingIntent.getBroadcast(context, REQUEST_DISMISS, dismiss, pendingFlags());

        NotificationCompat.Builder builder = new NotificationCompat.Builder(app, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(title)
            .setContentText(body)
            .setContentIntent(openIntent)
            // Swiping it away moves the chain on (without recording a Training
            // answer), so reminders keep coming without opening the app.
            .setDeleteIntent(dismissIntent)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT);
        builder.addAction(0, "Got it", ackIntent);
        // "まだ": the word is recorded as forgotten, so reminders can favour
        // the words the user cannot recall yet.
        builder.addAction(0, "Not yet", forgotIntent);

        try {
            NotificationManagerCompat.from(app).notify(NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // POST_NOTIFICATIONS revoked while reminders were on: nothing to
            // show, and the next alarm will retry.
        }
    }

    private static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager =
            (NotificationManager) context.getApplicationContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        // Created every time so an existing channel picks up a renamed
        // label (the system still keeps whatever the user customised).
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "Word reminders",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        channel.setDescription("Reviews word meanings every 10 minutes.");
        manager.createNotificationChannel(channel);
    }

    /** Remembers which word opened the app (survives a cold start by the OS). */
    public static void captureOpenWord(Context context, Intent intent) {
        if (intent == null) return;
        String vocabularyId = intent.getStringExtra(EXTRA_VOCABULARY_ID);
        if (vocabularyId == null || vocabularyId.isEmpty()) return;
        prefs(context).edit().putString(KEY_OPEN_WORD, vocabularyId).apply();
    }


}
