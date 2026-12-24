package expo.modules.pagernotifications

import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PagerNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PagerNotifications")
    // Let our service render notifications even on upgrades that already enabled delegation.
    OnCreate {
      FirebaseMessaging.getInstance().setNotificationDelegationEnabled(false)
    }
  }
}
