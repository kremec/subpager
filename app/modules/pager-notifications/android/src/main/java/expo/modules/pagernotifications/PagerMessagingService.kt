package expo.modules.pagernotifications

import android.app.NotificationManager
import android.content.Intent
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.Constants.MessageNotificationKeys
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.model.Notification as ExpoNotification
import expo.modules.notifications.notifications.model.NotificationAction
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.notifications.model.RemoteNotificationContent
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.service.NotificationsService
import org.json.JSONObject

private const val REVISION = "pagerRevision"
private fun JSONObject?.sessionTag() =
  this?.optString("pagerSessionId")?.takeIf { it.isNotBlank() }

class PagerMessagingService : ExpoFirebaseMessagingService() {
  // FCM normally displays background notifications without calling onMessageReceived.
  // Pass pager alerts through its data path, keeping deduplication and acknowledgements.
  override fun handleIntent(intent: Intent) {
    val message = intent.extras?.let(::RemoteMessage)
    if (message?.notification != null) {
      val content = RemoteNotificationContent(message)
      if (content.body.sessionTag() != null && !content.title.isNullOrBlank()) {
        intent.putExtra("title", content.title)
        intent.putExtra("message", content.text)
        intent.removeExtra(MessageNotificationKeys.ENABLE_NOTIFICATION)
        intent.removeExtra("gcm.notification.e")
      }
    }
    super.handleIntent(intent)
  }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val content = RemoteNotificationContent(remoteMessage)
    val data = content.body
    val tag = data.sessionTag()
    if (tag == null || data == null) {
      super.onMessageReceived(remoteMessage)
      return
    }

    val manager = getSystemService(NotificationManager::class.java) ?: return
    val current = manager.activeNotifications.firstOrNull { it.tag == tag }
    // Only the standard first alert can create a card. Updates never reopen one.
    if (current == null && data.has("pagerTitle")) return
    val revision = data.optInt(REVISION)
    if (current != null && revision <= current.notification.extras.getInt(REVISION, 1)) return

    val title = data.optString("pagerTitle", content.title.orEmpty()).trim()
    if (title.isEmpty()) return
    val body = data.optString("pagerBody", content.text.orEmpty())
    val builder = current?.let { NotificationCompat.Builder(this, it.notification) }
      ?: firstAlert(tag, content, remoteMessage)
    builder.setWrappingContent(this, title, body)
      .setOnlyAlertOnce(true)
    builder.extras.putInt(REVISION, revision)
    manager.notify(tag, current?.id ?: 0, builder.build())
  }

  private fun firstAlert(
    tag: String,
    content: RemoteNotificationContent,
    message: RemoteMessage
  ): NotificationCompat.Builder {
    val request = NotificationRequest(tag, content, FirebaseNotificationTrigger(message))
    val action = NotificationAction(NotificationResponse.DEFAULT_ACTION_IDENTIFIER, null, true)
    val tap = NotificationsService.createNotificationResponseIntent(
      this, ExpoNotification(request), action
    )
    return NotificationCompat.Builder(this, "pager-alerts")
      .setSmallIcon(applicationInfo.icon)
      .setAutoCancel(true)
      .setContentIntent(tap)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
  }
}
