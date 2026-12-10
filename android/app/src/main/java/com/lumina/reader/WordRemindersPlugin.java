package com.lumina.reader;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Bridge for {@link WordReminderService}. The word pool is handed over from
 * the web app, so the native side can keep the 10-minute chain running while
 * the app is closed.
 */
@CapacitorPlugin(name = "WordReminders")
public class WordRemindersPlugin extends Plugin {

    @PluginMethod
    public void configure(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled", false);
        JSArray words = call.getArray("words");
        JSONArray wordList = null;
        if (words != null) {
            try {
                wordList = new JSONArray(words.toString());
            } catch (JSONException error) {
                call.reject("Invalid word list");
                return;
            }
        }
        WordReminderService.configure(getContext(), Boolean.TRUE.equals(enabled), wordList);
        call.resolve();
    }

    @PluginMethod
    public void scheduleNext(PluginCall call) {
        WordReminderService.scheduleNext(getContext());
        call.resolve();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        WordReminderService.cancel(getContext());
        call.resolve();
    }

    @PluginMethod
    public void consumePending(PluginCall call) {
        JSONObject payload = WordReminderService.consumePending(getContext());
        try {
            call.resolve(JSObject.fromJSONObject(payload));
        } catch (JSONException error) {
            call.resolve(new JSObject());
        }
    }
}
