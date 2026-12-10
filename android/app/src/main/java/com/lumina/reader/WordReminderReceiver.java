package com.lumina.reader;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Receives the reminder alarm, the "わかった" / "まだ" actions and the
 * notification swipe-dismiss. None of these start the Activity.
 */
public class WordReminderReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (WordReminderService.ACTION_FIRE.equals(action)) {
            WordReminderService.fire(context);
        } else if (WordReminderService.ACTION_ACK.equals(action)) {
            WordReminderService.acknowledge(
                context,
                intent.getStringExtra(WordReminderService.EXTRA_VOCABULARY_ID)
            );
        } else if (WordReminderService.ACTION_FORGOT.equals(action)) {
            WordReminderService.forget(
                context,
                intent.getStringExtra(WordReminderService.EXTRA_VOCABULARY_ID)
            );
        } else if (WordReminderService.ACTION_DISMISS.equals(action)) {
            WordReminderService.dismiss(context);
        } else if (Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            // Alarms do not survive a reboot; re-arm the waiting reminder.
            WordReminderService.scheduleNext(context);
        }
    }
}
