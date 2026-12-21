package subbyte.updates

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.net.toFile
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ApkInstaller : Module() {
  override fun definition() = ModuleDefinition {
    Constant("buildNumber") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      PackageInfoCompat.getLongVersionCode(info).toInt()
    }

    AsyncFunction("requestPermission") {
      val activity = appContext.throwingActivity
      if (Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls()) {
        return@AsyncFunction true
      }
      val uri = Uri.parse("package:${activity.packageName}")
      activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, uri))
      false
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("install") { uri: Uri ->
      val activity = appContext.throwingActivity
      val apk = uri.toFile()
      val id = activity.packageName
      check(activity.packageManager.getPackageArchiveInfo(apk.path, 0)?.packageName == id)
      val content = FileProvider.getUriForFile(activity, "$id.FileSystemFileProvider", apk)
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(content, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      activity.startActivity(intent)
    }
  }
}
