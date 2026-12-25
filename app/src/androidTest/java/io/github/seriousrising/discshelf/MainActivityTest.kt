package io.github.seriousrising.discshelf

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Runs the real app on a device. The first test needs internet. */
@RunWith(AndroidJUnit4::class)
class MainActivityTest {
    private val files = InstrumentationRegistry.getInstrumentation().targetContext.filesDir
    private lateinit var app: ActivityScenario<MainActivity>

    @Before fun open() {
        File(files, "collection.json").delete()
        app = ActivityScenario.launch(MainActivity::class.java)
        waitFor("document.getElementById('lcount').textContent", "\"0 discs\"")
    }

    @After fun close() = app.close()

    @Test fun aScannedDiscIsFoundShownAndKept() {
        js("void onNative('scanned','0883929790708')")
        waitFor("discs.length", "1")
        waitFor("document.querySelector('.art')?.naturalWidth > 0", "true")
        assertEquals("\"4K\"", js("discs[0].format"))
        app.recreate()
        waitFor("typeof discs === 'undefined' ? 0 : discs.length", "1")
        assertEquals("3", js("discs[0].films.length"))
    }

    @Test fun backClosesTheDiscBeforeTheApp() {
        js("save([cleanDisc({id:1,title:'Dogma'})])")
        js("document.querySelector('.gcard').click()")
        waitFor("document.getElementById('detail').open", "true")
        app.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        waitFor("document.getElementById('detail').open", "false")
        app.onActivity { assertFalse(it.isFinishing) }
    }

    @Test fun aBackupBringsBackAnEmptiedShelf() {
        val backup = File(files, "backup.json").apply { delete() }
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val picker = object : Instrumentation.ActivityMonitor() {   // stands in for Android's file picker
            override fun onStartActivity(intent: Intent) =
                if (intent.action in setOf(Intent.ACTION_CREATE_DOCUMENT, Intent.ACTION_OPEN_DOCUMENT))
                    Instrumentation.ActivityResult(Activity.RESULT_OK, Intent().setData(Uri.fromFile(backup)))
                else null
        }
        instrumentation.addMonitor(picker)
        try {
            js("save([cleanDisc({id:1,title:'Amélie \"4K\"'})])")
            js("Android.exportFile('backup.json', writeCollection(discs))")
            waitFor("document.body.textContent.includes('Backup saved.')", "true")
            js("save([])")
            js("Android.importFile()")
            waitFor("discs.length", "1")
            assertEquals("true", js("discs[0].title === 'Amélie \"4K\"'"))
        } finally {
            instrumentation.removeMonitor(picker)
            backup.delete()
        }
    }

    @Test fun thePageStaysClearOfTheStatusBar() {
        app.onActivity {
            assertTrue((webView(it.findViewById(android.R.id.content))!!.parent as View).paddingTop > 0)
        }
    }

    @Test fun onlyTheMovieServicesCanBeReached() {
        for (url in listOf("https://example.com/", "http://thediscdb.com/", "file:///etc/hosts", "https://thediscdb.com.example.com/")) {
            js("window.got=null;void http('$url').then(r=>{got=r.status})")
            waitFor("window.got", "0")
        }
        js("window.cover=null;{const i=new Image();i.onload=()=>{window.cover='loaded'};i.onerror=()=>{window.cover='refused'};i.src=local('https://example.com/a.png')}")
        waitFor("window.cover", "\"refused\"")
        js("location.href='http://example.com/'")
        Thread.sleep(500)
        assertEquals("\"$HOST\"", js("location.host"))
    }

    private fun js(code: String): String {
        var result = ""
        val done = CountDownLatch(1)
        app.onActivity { activity ->
            webView(activity.findViewById(android.R.id.content))!!.evaluateJavascript(code) { result = it; done.countDown() }
        }
        check(done.await(10, TimeUnit.SECONDS)) { "No reply to: $code" }
        return result
    }

    private fun waitFor(code: String, expected: String) {
        val end = System.currentTimeMillis() + 30_000
        var got = ""
        while (System.currentTimeMillis() < end) {
            got = js(code)
            if (got == expected) return
            Thread.sleep(100)
        }
        assertEquals(code, expected, got)
    }

    private fun webView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { webView(view.getChildAt(it)) }
        else -> null
    }
}
