package expo.modules.pagernotifications

import android.content.Context
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat

internal fun NotificationCompat.Builder.setWrappingContent(
    context: Context,
    title: String,
    body: String
): NotificationCompat.Builder {
    fun layout(heading: String) = RemoteViews(context.packageName, R.layout.wrapped_notification).apply {
        setTextViewText(R.id.wrapped_notification_title, heading)
        setTextViewText(R.id.wrapped_notification_body, body)
    }

    val first = title.substringBefore('\n')
    val expanded = layout(title)
    return setContentTitle(first)
        .setContentText(body)
        .setStyle(NotificationCompat.DecoratedCustomViewStyle())
        .setCustomContentView(if (first == title) expanded else layout(first))
        .setCustomHeadsUpContentView(expanded)
        .setCustomBigContentView(expanded)
}
