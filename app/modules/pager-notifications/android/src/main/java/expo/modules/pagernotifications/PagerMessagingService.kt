package expo.modules.pagernotifications

import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.graphics.Typeface
import android.text.SpannableString
import android.text.Spanned
import android.text.style.StyleSpan
import android.widget.RemoteViews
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
    val update = data.has("pagerTitle")
    if (current == null && update) return
    val revision = data.optInt(REVISION)
    if (current != null && revision <= current.notification.extras.getInt(REVISION, 1)) return
    val title = if (update) data.optString("pagerTitle") else content.title.orEmpty()
    val body = if (update) data.optString("pagerBody") else content.text.orEmpty()
    val titles = title.lineSequence().filter { it.isNotBlank() }.toList()
    if (titles.isEmpty()) return
    val expanded = RemoteViews(packageName, R.layout.pager_notification_expanded).apply {
      for (title in titles) {
        val row = RemoteViews(packageName, R.layout.pager_notification_title)
        row.setTextViewText(R.id.pager_notification_title, title)
        addView(R.id.pager_notification_titles, row)
      }
      setTextViewText(R.id.pager_notification_body, body)
    }
    // Let the message use any space left after the title in Android's compact view.
    val first = titles.first()
    val compact = RemoteViews(packageName, R.layout.pager_notification_compact).apply {
      val preview = SpannableString("$first  $body")
      preview.setSpan(StyleSpan(Typeface.BOLD), 0, first.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      setTextViewText(R.id.pager_notification_preview, preview)
    }
    val original = current?.notification ?: firstAlert(tag, content, remoteMessage)
    val replacement = Notification.Builder.recoverBuilder(this, original)
      .setContentTitle(first)
      .setContentText(body)
      .setStyle(Notification.DecoratedCustomViewStyle())
      .setCustomContentView(compact)
      .setCustomHeadsUpContentView(expanded)
      .setCustomBigContentView(expanded)
      .setOnlyAlertOnce(true)
    replacement.extras.putInt(REVISION, revision)
    manager.notify(tag, current?.id ?: 0, replacement.build())
  }

  private fun firstAlert(
    tag: String,
    content: RemoteNotificationContent,
    message: RemoteMessage
  ): Notification {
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
      .build()
  }
}
