package com.Mindwhile.neuratalk

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var linksChannel: MethodChannel? = null
    private var initialLink: String? = null

    /** Only group invite links and call links are handed to the app. */
    private fun inviteLinkOf(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val uri = intent.data ?: return null
        val path = uri.path ?: ""
        val ok = (uri.scheme == "neuratalk" && (uri.host == "g" || uri.host == "call")) ||
            (uri.scheme == "https" && (uri.host == "neuratalk.in" || uri.host == "www.neuratalk.in") &&
                (path.startsWith("/g/") || path.startsWith("/call/")))
        return if (ok) uri.toString() else null
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        initialLink = inviteLinkOf(intent)
        linksChannel = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "neuratalk/links").apply {
            setMethodCallHandler { call, result ->
                if (call.method == "initialLink") {
                    result.success(initialLink)
                    initialLink = null
                } else result.notImplemented()
            }
        }
        // SIM binding: SIM present, operators (MCC+MNC) and, when the phone allows, the numbers.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "neuratalk/sim").setMethodCallHandler { call, result ->
            if (call.method != "info") { result.notImplemented(); return@setMethodCallHandler }
            try { result.success(simInfo()) } catch (e: Exception) { result.error("SIM", e.message, null) }
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "neuratalk/ongoing_call").setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "start" -> {
                        val intent = Intent(this, OngoingCallService::class.java)
                            .putExtra(OngoingCallService.EXTRA_VIDEO, call.argument<Boolean>("video") ?: false)
                            .putExtra(OngoingCallService.EXTRA_PEER, call.argument<String>("peer"))
                            .putExtra(OngoingCallService.EXTRA_SCREEN, call.argument<Boolean>("screen") ?: false)
                        ContextCompat.startForegroundService(this, intent)
                        result.success(true)
                    }
                    "stop" -> {
                        startService(Intent(this, OngoingCallService::class.java).setAction(OngoingCallService.ACTION_STOP))
                        result.success(true)
                    }
                    else -> result.notImplemented()
                }
            } catch (e: Exception) {
                result.error("ONGOING_CALL", e.message, null)
            }
        }
    }

    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun simInfo(): Map<String, Any> {
        val tm = getSystemService(TELEPHONY_SERVICE) as TelephonyManager
        val operators = mutableListOf<String>()
        val numbers = mutableListOf<String>()
        val hasState = granted(Manifest.permission.READ_PHONE_STATE)
        var anyReady = tm.simState == TelephonyManager.SIM_STATE_READY
        if (hasState) {
            val sm = getSystemService(TELEPHONY_SUBSCRIPTION_SERVICE) as SubscriptionManager
            val subs = try { sm.activeSubscriptionInfoList } catch (_: SecurityException) { null }
            subs?.forEach { info ->
                val mcc = if (Build.VERSION.SDK_INT >= 29) info.mccString else @Suppress("DEPRECATION") info.mcc.toString()
                val mnc = if (Build.VERSION.SDK_INT >= 29) info.mncString else @Suppress("DEPRECATION") info.mnc.toString().padStart(2, '0')
                if (!mcc.isNullOrEmpty() && !mnc.isNullOrEmpty()) operators.add(mcc + mnc)
                val number = try {
                    if (Build.VERSION.SDK_INT >= 33) {
                        if (granted(Manifest.permission.READ_PHONE_NUMBERS)) sm.getPhoneNumber(info.subscriptionId) else null
                    } else @Suppress("DEPRECATION") info.number
                } catch (_: SecurityException) { null }
                if (!number.isNullOrBlank()) numbers.add(number)
            }
            if (!subs.isNullOrEmpty()) anyReady = true
        } else {
            tm.simOperator?.takeIf { it.length >= 5 }?.let { operators.add(it) }
        }
        return mapOf("simReady" to anyReady, "operators" to operators.distinct(), "numbers" to numbers.distinct(), "permission" to hasState)
    }

    // App already open (singleTask): a tapped link arrives here.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        inviteLinkOf(intent)?.let { linksChannel?.invokeMethod("link", it) }
    }
}
