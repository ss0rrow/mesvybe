package com.vybe.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "FloatingChat")
class FloatingChatPlugin : Plugin() {

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        val ret = JSObject()
        ret.put("available", canDrawOverlays())
        call.resolve(ret)
    }

    @PluginMethod
    fun isRunning(call: PluginCall) {
        val ret = JSObject()
        ret.put("running", FloatingChatService.isRunning)
        call.resolve(ret)
    }

    @PluginMethod
    fun start(call: PluginCall) {
        if (!canDrawOverlays()) {
            openOverlaySettings()
            val ret = JSObject()
            ret.put("started", false)
            ret.put("needsPermission", true)
            call.resolve(ret)
            return
        }
        sendServiceIntent(FloatingChatService.ACTION_START, foreground = true)
        val ret = JSObject()
        ret.put("started", true)
        ret.put("needsPermission", false)
        call.resolve(ret)
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        if (FloatingChatService.isRunning) {
            sendServiceIntent(FloatingChatService.ACTION_STOP, foreground = false)
        }
        val ret = JSObject()
        ret.put("stopped", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun expand(call: PluginCall) {
        if (FloatingChatService.isRunning) {
            sendServiceIntent(FloatingChatService.ACTION_EXPAND, foreground = false)
        }
        val ret = JSObject()
        ret.put("expanded", true)
        call.resolve(ret)
    }

    @PluginMethod
    fun collapse(call: PluginCall) {
        if (FloatingChatService.isRunning) {
            sendServiceIntent(FloatingChatService.ACTION_COLLAPSE, foreground = false)
        }
        val ret = JSObject()
        ret.put("collapsed", true)
        call.resolve(ret)
    }

    private fun canDrawOverlays(): Boolean = Settings.canDrawOverlays(context)

    private fun openOverlaySettings() {
        val intent = Intent(
            Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
            Uri.parse("package:${context.packageName}")
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }

    private fun sendServiceIntent(action: String, foreground: Boolean) {
        // Передаём мост и базовый URL до старта сервиса, чтобы WebView
        // поднялся с тем же origin и общей сессией.
        bridge?.let {
            FloatingChatService.bridge = it
            FloatingChatService.appBaseUrl = it.appUrl?.let { url ->
                runCatching {
                    val u = Uri.parse(url)
                    "${u.scheme}://${u.authority}"
                }.getOrNull()
            }
        }
        val intent = Intent(context, FloatingChatService::class.java).setAction(action)
        if (foreground) {
            ContextCompat.startForegroundService(context, intent)
        } else {
            context.startService(intent)
        }
    }
}
