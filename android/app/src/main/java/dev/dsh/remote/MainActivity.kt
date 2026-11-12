package dev.dsh.remote

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.ViewModelProvider
import dev.dsh.remote.ui.AppRoot
import dev.dsh.remote.util.PairLinks

class MainActivity : ComponentActivity() {

    private var viewModel: AppViewModel? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val vm = ViewModelProvider(this, AppViewModel.Factory(applicationContext))
            .get(AppViewModel::class.java)
        viewModel = vm
        setContent {
            AppRoot(vm)
        }
        // 冷启动深链只处理一次；配置变更重建时 savedInstanceState 非空，不重复触发配对
        if (savedInstanceState == null) {
            handlePairIntent(intent)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handlePairIntent(intent)
    }

    /**
     * 处理 `dshremote://pair?...` 深链（系统相机扫码即可拉起）：
     * 解析与自动配对都交给 ViewModel，页面自动切换到配对页。
     */
    private fun handlePairIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (!data.scheme.equals(PairLinks.SCHEME, ignoreCase = true)) return
        viewModel?.consumePairPayload(data.toString())
        // 消费一次，避免 Activity 重建/重复 onNewIntent 时重复配对
        intent.data = null
    }
}
