package com.lumina.reader;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WordRemindersPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        // A reminder tap opens this Activity with the word id attached.
        WordReminderService.captureOpenWord(this, getIntent());
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        WordReminderService.captureOpenWord(this, intent);
    }
}
