package com.even.kotlin.data

import android.content.Context

/** Persists the last connected device so the next launch can offer a quick reconnect. */
class SettingsStore(context: Context) {
    private val prefs = context.getSharedPreferences("even_kotlin_prefs", Context.MODE_PRIVATE).also { p ->
        // Remove any legacy account/session keys from older builds (accounts are no longer used).
        val legacyAccountKeys = p.all.keys.filter { it.startsWith("account_") }
        if (legacyAccountKeys.isNotEmpty()) {
            val editor = p.edit()
            legacyAccountKeys.forEach { editor.remove(it) }
            editor.apply()
        }
    }

    var lastDeviceName: String?
        get() = prefs.getString("last_name", null)
        set(value) = prefs.edit().putString("last_name", value).apply()

    var lastDeviceAddress: String?
        get() = prefs.getString("last_address", null)
        set(value) = prefs.edit().putString("last_address", value).apply()

    var lastFamily: String?
        get() = prefs.getString("last_family", null)
        set(value) = prefs.edit().putString("last_family", value).apply()

    // Notification forwarding preferences.
    var notifEnabled: Boolean
        get() = prefs.getBoolean("notif_enabled", true)
        set(value) = prefs.edit().putBoolean("notif_enabled", value).apply()

    var notifAutoDisplay: Boolean
        get() = prefs.getBoolean("notif_auto_display", true)
        set(value) = prefs.edit().putBoolean("notif_auto_display", value).apply()

    var notifDurationSec: Int
        get() = prefs.getInt("notif_duration_sec", 8)
        set(value) = prefs.edit().putInt("notif_duration_sec", value.coerceIn(3, 30)).apply()

    var notifAvoidDisturb: Boolean
        get() = prefs.getBoolean("notif_avoid_disturb", false)
        set(value) = prefs.edit().putBoolean("notif_avoid_disturb", value).apply()

    var notifForwardIncoming: Boolean
        get() = prefs.getBoolean("notif_forward_incoming", false)
        set(value) = prefs.edit().putBoolean("notif_forward_incoming", value).apply()


    // G2 notification whitelist (pushed to user/notify_whitelist.json).
    var notifWhitelistApps: String?
        get() = prefs.getString("notif_whitelist_apps", null)
        set(value) = prefs.edit().putString("notif_whitelist_apps", value).apply()

    var notifWhitelistDisabled: Boolean
        get() = prefs.getBoolean("notif_whitelist_disabled", false)
        set(value) = prefs.edit().putBoolean("notif_whitelist_disabled", value).apply()

    // Paired R1 ring (latest binding, mirrored from linkToGlasses).
    var pairedRingAddress: String?
        get() = prefs.getString("paired_ring_address", null)
        set(value) = prefs.edit().putString("paired_ring_address", value).apply()

    var pairedRingName: String?
        get() = prefs.getString("paired_ring_name", null)
        set(value) = prefs.edit().putString("paired_ring_name", value).apply()

    // Built-in local GoMore activation (no server/API/account).
    var goMoreLocalEnabled: Boolean
        get() = prefs.getBoolean("gomore_local_enabled", false)
        set(value) = prefs.edit().putBoolean("gomore_local_enabled", value).apply()

    var goMoreLocalPkey: String?
        get() = prefs.getString("gomore_local_pkey", null)
        set(value) = prefs.edit().putString("gomore_local_pkey", value).apply()

    var goMoreLocalActivatedAt: Long
        get() = prefs.getLong("gomore_local_activated_at", 0L)
        set(value) = prefs.edit().putLong("gomore_local_activated_at", value).apply()

    var goMoreRawExportPath: String?
        get() = prefs.getString("gomore_raw_export_path", null)
        set(value) = prefs.edit().putString("gomore_raw_export_path", value).apply()

    var goMoreReadyExportPath: String?
        get() = prefs.getString("gomore_ready_export_path", null)
        set(value) = prefs.edit().putString("gomore_ready_export_path", value).apply()

    fun clearLastDevice() {
        prefs.edit().remove("last_name").remove("last_address").remove("last_family").apply()
    }
}
