package com.vybe.app

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Bundle

// Прозрачная activity: сервис не может сам показать системный диалог
// разрешений, поэтому плавающее окно запускает её для CAMERA/RECORD_AUDIO.
class CallPermissionActivity : Activity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val needed = mutableListOf<String>()
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.CAMERA)
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (needed.isEmpty()) {
            FloatingChatService.onCallPermissionsResult(true)
            finish()
            return
        }
        requestPermissions(needed.toTypedArray(), REQ)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ) {
            val granted = grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }
            FloatingChatService.onCallPermissionsResult(granted)
        }
        finish()
    }

    companion object {
        private const val REQ = 7201
    }
}
