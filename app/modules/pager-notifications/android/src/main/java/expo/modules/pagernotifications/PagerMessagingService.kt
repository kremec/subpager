package expo.modules.pagernotifications

import android.app.Notification
import android.app.NotificationManager
import android.graphics.Typeface
import android.text.SpannableString
import android.text.Spanned
import android.text.style.StyleSpan
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.interfaces.INotificationContent
import expo.modules.notifications.notifications.model.Notification as ExpoNotification
import expo.modules.notifications.notifications.model.NotificationAction
import expo.modules.notifications.notifications.model.NotificationData
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.notifications.model.RemoteNotificationContent
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.FirebaseMessagingDelegate
import org.json.JSONObject

private const val REVISION = "pagerRevision"
private fun JSONObject?.sessionTag() =
  this?.optString("pagerSessionId")?.takeIf { it.isNotBlank() }

class PagerMessagingService : ExpoFirebaseMessagingService() {
  override val firebaseMessagingDelegate by lazy {
    object : FirebaseMessagingDelegate(this@PagerMessagingService) {
      // FCM uses the push tag in the background. Give Expo's foreground card the same tag.
      override fun createNotificationRequest(
        identifier: String,
        content: INotificationContent,
        notificationTrigger: FirebaseNotificationTrigger
      ): NotificationRequest =
        super.createNotificationRequest(
          content.body.sessionTag() ?: identifier,
          content,
          notificationTrigger
        )
    }
  }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = NotificationData(remoteMessage.data).body
    if (remoteMessage.notification != null || data == null || !data.has("pagerTitle")) {
      super.onMessageReceived(remoteMessage)
      return
    }

    val tag = data.sessionTag() ?: return
    val manager = getSystemService(NotificationManager::class.java) ?: return
    // A follow-up enriches a visible card; never resurrect a dismissed notification.
    val current = manager.activeNotifications.firstOrNull { it.tag == tag }
    if (current == null && !data.optBoolean("pagerAlert")) return
    val revision = data.optInt(REVISION)
    if (current != null && revision <= current.notification.extras.getInt(REVISION, 1)) return
    val titles = data.optString("pagerTitle").lineSequence().filter { it.isNotBlank() }.toList()
    if (titles.isEmpty()) return
    val body = data.optString("pagerBody")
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
    val original = current?.notification ?: firstAlert(tag, remoteMessage)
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

  private fun firstAlert(tag: String, message: RemoteMessage): Notification {
    val request = NotificationRequest(
      tag,
      RemoteNotificationContent(message),
      FirebaseNotificationTrigger(message)
    )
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
