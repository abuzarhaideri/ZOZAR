package expo.modules.zozarexactalarm

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Space
import android.widget.TextView
import org.json.JSONObject
import kotlin.random.Random

class ZoZarAlarmActivity : Activity() {
  private lateinit var alarm: JSONObject
  private lateinit var root: LinearLayout
  private var step = 0
  private var answers = emptyList<String>()
  private var prompts = emptyList<String>()
  private var input: EditText? = null
  /** The last ring was solved, and this screen is only waiting for the phone to be unlocked. */
  private var finished = false

  // Hearth dark palette. The ring screen is always dark: it is shown at night, over the lock screen.
  private val colorBackground = Color.rgb(28, 28, 25)      // #1C1C19
  private val colorSurface = Color.rgb(41, 41, 35)         // #292923
  private val colorText = Color.rgb(243, 237, 223)         // #F3EDDF
  private val colorTextSecondary = Color.rgb(183, 178, 164) // #B7B2A4
  private val colorSubtle = Color.rgb(162, 157, 144)       // #A29D90, theme dark `subtle`, for hint text
  private val colorFill = Color.rgb(231, 187, 114)         // #E7BB72
  private val colorOnFill = Color.rgb(41, 35, 25)          // #292319
  private val colorError = Color.rgb(238, 154, 134)        // #EE9A86

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) { setShowWhenLocked(true); setTurnScreenOn(true) }
    else window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD)
    showRinging(intent.getStringExtra(AlarmScheduler.EXTRA_ALARM_ID))
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    // A second alarm going off must not wipe out a half-solved challenge. It is shown next.
    if (!isCurrentRinging()) showRinging(intent.getStringExtra(AlarmScheduler.EXTRA_ALARM_ID))
  }

  override fun onResume() {
    super.onResume()
    // Switched off or deleted in the app while this screen was behind it.
    if (!finished && !isFinishing && !isCurrentRinging()) showRinging(null)
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    // The alarm cannot be dismissed without a choice.
    if (finished) finish()
  }

  private fun isCurrentRinging() = ::alarm.isInitialized && AlarmStore.ringing(this, alarm.getString("alarmId")) != null

  /** Shows the wanted ring, or whichever one is going. Only a ring can be shown: Android
   * also opens this screen from its upcoming-alarm shortcut, hours before there is one. */
  private fun showRinging(wantedId: String?) {
    val ring = wantedId?.let { AlarmStore.ringing(this, it) } ?: AlarmStore.ringing(this).lastOrNull()
    if (ring == null) {
      packageManager.getLaunchIntentForPackage(packageName)?.let { launch -> runCatching { startActivity(launch) } }
      finish()
      return
    }
    finished = false
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    alarm = ring
    showRing()
  }

  private fun base(): LinearLayout {
    root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setPadding(dp(28), dp(52), dp(28), dp(30))
      setBackgroundColor(colorBackground)
    }
    window.decorView.setBackgroundColor(colorBackground)
    // Scrolls when it has to. On a small phone, in landscape or with large text the button
    // would otherwise lie below the screen, and with it the only way to stop the alarm.
    val scroll = ScrollView(this).apply {
      isFillViewport = true
      addView(root, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT))
      // Android 15 draws apps behind the system bars and the keyboard. Before that these are
      // already taken care of, and arrive here as zero.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) setOnApplyWindowInsetsListener { view, insets ->
        val covered = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
        view.setPadding(covered.left, covered.top, covered.right, covered.bottom)
        insets
      }
    }
    setContentView(scroll)
    root.addView(label("ZO-ZAR", 14f, colorTextSecondary).apply { letterSpacing = .08f })
    root.addView(Space(this).apply { minimumHeight = dp(42) })
    return root
  }

  private fun showRing() {
    base()
    // Follow the phone's own 12/24-hour setting, as every React screen does.
    val pattern = if (android.text.format.DateFormat.is24HourFormat(this)) "HH:mm" else "h:mm a"
    val time = java.text.SimpleDateFormat(pattern, java.util.Locale.getDefault()).format(java.util.Date())
    root.addView(label(time, 58f, colorText).apply { setTypeface(typeface, android.graphics.Typeface.BOLD) })
    root.addView(label(alarm.optString("title", "It’s time to wake up."), 24f, colorText).apply { gravity = Gravity.CENTER; setPadding(0, dp(12), 0, dp(8)) })
    root.addView(label("Take it one step at a time.", 16f, colorTextSecondary).apply { gravity = Gravity.CENTER })
    root.addView(Space(this).apply { layoutParams = LinearLayout.LayoutParams(1, 0, 1f) })
    // A sound check has nothing to confirm, so it can simply be stopped.
    if (alarm.optBoolean("isTest")) { root.addView(button("Stop sound check", true) { complete() }); return }
    val error = label("", 14f, colorError).apply { gravity = Gravity.CENTER; visibility = View.GONE }
    root.addView(error)
    root.addView(button("I’m awake", true) { beginChallenge() })
    if (alarm.optInt("snoozeCount", 0) < 1) root.addView(button("Snooze 5 minutes", false) {
      runCatching { AlarmScheduler.snooze(this, alarm.getString("alarmId"), 5) }
        .onSuccess { if (AlarmStore.ringing(this).isEmpty()) finish() else showRinging(null) }
        .onFailure { error.text = "Android would not allow a snooze. Finish the challenge to stop this alarm."; error.visibility = View.VISIBLE }
    })
    else root.addView(label("You’ve already snoozed once. Finish the challenge to stop this alarm.", 16f, colorTextSecondary).apply { gravity = Gravity.CENTER; setPadding(0, dp(18), 0, 0) })
  }

  private fun beginChallenge() {
    val difficulty = alarm.optString("difficulty", "Easy")
    // Fresh numbers every time. A repeating alarm that asked the same question each morning
    // could soon be answered half asleep.
    fun pick(from: Int, count: Int) = from + Random.nextInt(count)
    when (difficulty) {
      "Easy" -> {
        val a = pick(3, 6); val b = pick(1, 3); val c = pick(5, 4); val d = pick(1, 4)
        prompts = listOf("What is $a + $b?", "What is $c − $d?"); answers = listOf("${a + b}", "${c - d}")
      }
      "Medium" -> {
        val a = pick(24, 31); val b = pick(12, 17); val c = pick(61, 25); val d = pick(20, 20); val e = pick(33, 30); val f = pick(11, 19)
        prompts = listOf("What is $a + $b?", "What is $c − $d?", "What is $e + $f?"); answers = listOf("${a + b}", "${c - d}", "${e + f}")
      }
      else -> {
        val passage = "Morning arrives quietly, and I meet it with patience. I breathe, sit up, place my feet on the floor, drink some water, and begin this new day with calm focus."
        prompts = listOf("Type this passage exactly:\n\n$passage"); answers = listOf(passage)
      }
    }
    step = 0
    showStep(difficulty)
  }

  private fun showStep(difficulty: String) {
    base()
    root.addView(label("$difficulty challenge", 16f, colorText).apply { setTypeface(typeface, android.graphics.Typeface.BOLD) })
    root.addView(label("Step ${step + 1} of ${prompts.size}", 14f, colorTextSecondary).apply { setPadding(0, dp(8), 0, dp(28)) })
    root.addView(label(prompts[step], if (difficulty == "Hard") 19f else 34f, colorText).apply { gravity = Gravity.CENTER })
    input = EditText(this).apply {
      setTextColor(colorText); setHintTextColor(colorSubtle); hint = if (difficulty == "Hard") "Type the passage" else "Your answer"
      background = rounded(colorSurface, 12); setPadding(dp(16), dp(14), dp(16), dp(14)); textSize = 17f
      if (difficulty != "Hard") inputType = android.text.InputType.TYPE_CLASS_NUMBER or android.text.InputType.TYPE_NUMBER_FLAG_SIGNED
      gravity = Gravity.TOP; minHeight = if (difficulty == "Hard") dp(150) else dp(58)
    }
    root.addView(input, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(28) })
    val error = label("", 14f, colorError).apply { visibility = View.INVISIBLE; setPadding(0, dp(10), 0, 0) }
    root.addView(error)
    root.addView(Space(this).apply { layoutParams = LinearLayout.LayoutParams(1, 0, 1f) })
    fun submit() {
      if (input?.text?.toString()?.trim() != answers[step]) { error.text = "That answer isn’t right yet. Try again."; error.visibility = View.VISIBLE; return }
      if (step < prompts.lastIndex) { step += 1; showStep(difficulty) } else complete()
    }
    root.addView(button(if (step == prompts.lastIndex) "I’m awake" else "Continue", true) { submit() })
    if (difficulty != "Hard") input?.apply {
      imeOptions = EditorInfo.IME_ACTION_DONE
      setOnEditorActionListener { _, action, _ -> (action == EditorInfo.IME_ACTION_DONE).also { if (it) submit() } }
    }
    input?.requestFocus()
  }

  private fun complete() {
    AlarmScheduler.complete(this, alarm.getString("alarmId"))
    if (AlarmStore.ringing(this).isNotEmpty()) { showRinging(null); return }
    if (alarm.optBoolean("isTest")) { finish(); return }
    finished = true
    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && keyguard.isKeyguardLocked) showUnlock(keyguard) else openConfirmation()
  }

  /** The wake is already recorded on this phone, but only the app can send it, and the app
   * cannot run behind a locked screen. So the phone is asked to unlock. */
  @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
  private fun showUnlock(keyguard: KeyguardManager) {
    fun unlock() = keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
      // Another alarm may have gone off while the phone was being unlocked. This screen is
      // then about that one, and it has not been answered.
      override fun onDismissSucceeded() { if (finished) openConfirmation() }
    })
    base()
    root.addView(label("Your alarm has stopped.", 28f, colorText).apply { gravity = Gravity.CENTER; setTypeface(typeface, android.graphics.Typeface.BOLD) })
    root.addView(label("Unlock your phone so ZO-ZAR can record that you’re up.", 16f, colorTextSecondary).apply { gravity = Gravity.CENTER; setPadding(0, dp(12), 0, 0) })
    root.addView(Space(this).apply { layoutParams = LinearLayout.LayoutParams(1, 0, 1f) })
    root.addView(button("Unlock", true) { unlock() })
    unlock()
  }

  private fun openConfirmation() {
    val launch = Intent(Intent.ACTION_VIEW, Uri.parse("zo-zar://wake/${alarm.getString("alarmId")}?nativeCompleted=1&at=${System.currentTimeMillis()}")).apply { setPackage(packageName); addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP) }
    runCatching { startActivity(launch) }
    finish()
  }

  private fun rounded(color: Int, radiusDp: Int): GradientDrawable {
    val shape = GradientDrawable()
    shape.setCornerRadius(dp(radiusDp).toFloat())
    shape.setColor(color)
    return shape
  }

  private fun label(text: String, size: Float, color: Int) = TextView(this).apply { this.text = text; textSize = size; setTextColor(color); setLineSpacing(0f, 1.12f) }
  private fun button(text: String, primary: Boolean, action: () -> Unit) = Button(this).apply {
    this.text = text; isAllCaps = false; textSize = 17f; minHeight = dp(62); minimumHeight = dp(62)
    setTextColor(if (primary) colorOnFill else colorText)
    val pressed = if (primary) Color.argb(48, 41, 35, 25) else Color.argb(36, 243, 237, 223)
    background = RippleDrawable(ColorStateList.valueOf(pressed), rounded(if (primary) colorFill else colorSurface, 16), null)
    stateListAnimator = null
    setPadding(dp(20), dp(12), dp(20), dp(12))
    setOnClickListener { action() }
    layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) }
  }
  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
