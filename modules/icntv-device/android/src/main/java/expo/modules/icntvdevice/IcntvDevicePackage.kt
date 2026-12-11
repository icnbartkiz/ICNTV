package expo.modules.icntvdevice

import android.content.Context
import android.view.KeyEvent
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityHandler

/**
 * Touche micro / recherche de la télécommande (KEYCODE_SEARCH, KEYCODE_VOICE_ASSIST) :
 * tant que l'écran Recherche d'ICNTV la demande (`setVoiceKeyCapture(true)`), elle est
 * consommée ici et transmise au JS (dictée intégrée) au lieu d'ouvrir l'assistant global.
 * KEYCODE_ASSIST reste géré par le système (jamais transmis aux applications).
 */
object VoiceKeyBridge {
  @Volatile
  var captureEnabled = false

  @Volatile
  var listener: (() -> Unit)? = null

  fun isVoiceKey(keyCode: Int) =
    keyCode == KeyEvent.KEYCODE_SEARCH || keyCode == KeyEvent.KEYCODE_VOICE_ASSIST
}

class IcntvDevicePackage : Package {
  override fun createReactActivityHandlers(activityContext: Context): List<ReactActivityHandler> =
    listOf(object : ReactActivityHandler {
      override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (!VoiceKeyBridge.captureEnabled || !VoiceKeyBridge.isVoiceKey(keyCode)) return false
        if ((event?.repeatCount ?: 0) == 0) VoiceKeyBridge.listener?.invoke()
        return true
      }

      override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean =
        VoiceKeyBridge.captureEnabled && VoiceKeyBridge.isVoiceKey(keyCode)
    })
}
