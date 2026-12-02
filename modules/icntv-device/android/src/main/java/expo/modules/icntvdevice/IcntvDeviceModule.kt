package expo.modules.icntvdevice

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.NetworkInterface
import java.util.Collections

/** Interfaces créées par les clients VPN (OpenVPN, WireGuard, IPsec, PPTP/L2TP…). */
private val VPN_INTERFACE = Regex("""^(tun|tap|ppp|wg|ipsec|utun)\d*.*""", RegexOption.IGNORE_CASE)

/**
 * Fonctions Android utilisées par ICNTV :
 * - état VPN fiable (expo-network classe un VPN sur Wi-Fi comme « WIFI ») ;
 * - lancement d'une application, y compris les applis Android TV (Leanback).
 */
class IcntvDeviceModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("IcntvDevice")

    Function("getVpnInfo") {
      val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      val activeIsVpn = cm.activeNetwork
        ?.let { cm.getNetworkCapabilities(it) }
        ?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ?: false

      @Suppress("DEPRECATION")
      val anyVpnNetwork = cm.allNetworks.any {
        cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
      }

      val interfaces = try {
        NetworkInterface.getNetworkInterfaces()
          ?.let { Collections.list(it) }
          ?.filter { it.isUp && VPN_INTERFACE.matches(it.name) }
          ?.map { it.name }
          ?: emptyList()
      } catch (e: Exception) {
        emptyList()
      }

      mapOf(
        "activeNetworkIsVpn" to activeIsVpn,
        "anyVpnNetwork" to anyVpnNetwork,
        "interfaces" to interfaces,
      )
    }

    Function("isAppInstalled") { packageName: String ->
      try {
        @Suppress("DEPRECATION")
        context.packageManager.getPackageInfo(packageName, 0)
        true
      } catch (e: PackageManager.NameNotFoundException) {
        false
      }
    }

    /** Renvoie `false` si l'application n'est pas installée / pas lançable. */
    Function("launchApp") { packageName: String ->
      val pm = context.packageManager
      val intent = pm.getLaunchIntentForPackage(packageName)
        ?: pm.getLeanbackLaunchIntentForPackage(packageName)
        ?: return@Function false
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      appContext.throwingActivity.startActivity(intent)
      true
    }
  }
}
