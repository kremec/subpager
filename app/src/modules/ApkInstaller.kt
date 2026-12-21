package subbyte.updates

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class ApkInstaller : Module() {
  override fun definition() = ModuleDefinition {
    Constant("buildNumber") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      PackageInfoCompat.getLongVersionCode(info).toInt()
    }

    AsyncFunction("install") Coroutine { url: String ->
      val context = appContext.throwingActivity.application
      val manager = context.packageManager
      val id = context.packageName
      if (Build.VERSION.SDK_INT >= 26 && !manager.canRequestPackageInstalls()) {
        val settings = Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$id"))
        appContext.throwingActivity.startActivity(settings)
        return@Coroutine false
      }

      val apk = File(context.cacheDir, "update.apk")
      withContext(Dispatchers.IO) {
        val connection = URL(url).openConnection() as HttpsURLConnection
        try {
          connection.connectTimeout = 15_000
          connection.readTimeout = 60_000
          check(connection.responseCode == 200)
          connection.inputStream.use { input -> apk.outputStream().use { input.copyTo(it) } }
          check(manager.getPackageArchiveInfo(apk.path, 0)?.packageName == id)
        } catch (error: Exception) {
          apk.delete()
          throw error
        } finally {
          connection.disconnect()
        }
      }

      val uri = FileProvider.getUriForFile(context, "$id.FileSystemFileProvider", apk)
      val install = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      appContext.throwingActivity.startActivity(install)
      true
    }
  }
}
