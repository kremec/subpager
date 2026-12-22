package expo.modules.pagernotifications

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PagerNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PagerNotifications")
    Constant("supportsFirstAlert") { true }
  }
}
