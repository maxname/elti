package sh.elti.app

import android.content.res.Configuration
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    keepClearOfSystemBars(findViewById(android.R.id.content))
  }

  /**
   * Edge to edge (enforced from Android 15), the web view would lie under the
   * status bar, the gesture bar and the keyboard, and the web view does not
   * tell the page so (env(safe-area-inset-*) stays 0). So the page is kept
   * clear of them here: the screen less the bars, the camera's cutout and
   * the keyboard, which also makes the page shorter while the keyboard is up
   * (visualViewport, src/lib/layout.ts). What shows under the bars is the
   * page's own ground (styles.css, --color-base-top and -bottom).
   */
  private fun keepClearOfSystemBars(content: View) {
    val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    content.background =
      GradientDrawable(
        GradientDrawable.Orientation.TOP_BOTTOM,
        if (night) intArrayOf(0xFF1E1C23.toInt(), 0xFF121017.toInt()) else intArrayOf(0xFFF4F2F6.toInt(), 0xFFE5E2E9.toInt()),
      )
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val clear =
        insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime(),
        )
      view.setPadding(clear.left, clear.top, clear.right, clear.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }
}
