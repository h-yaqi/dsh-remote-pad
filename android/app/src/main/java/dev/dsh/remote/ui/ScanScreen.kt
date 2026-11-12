package dev.dsh.remote.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FlashOff
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.ChecksumException
import com.google.zxing.DecodeHintType
import com.google.zxing.FormatException
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import dev.dsh.remote.util.PairLinks
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 应用内扫码配对：CameraX 预览 + ImageAnalysis，ZXing 解 QR。
 * 解出 `dshremote://pair?...` 后回调一次并结束；权限由调用方（PairingScreen）负责申请。
 */
@Composable
fun ScanScreen(
    onResult: (String) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val mainExecutor = remember { ContextCompat.getMainExecutor(context) }
    val analysisExecutor = remember { Executors.newSingleThreadExecutor() }
    val resultCallback by rememberUpdatedState(onResult)

    val previewView = remember {
        PreviewView(context).apply {
            scaleType = PreviewView.ScaleType.FILL_CENTER
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        }
    }

    var camera by remember { mutableStateOf<Camera?>(null) }
    var torchOn by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    val handled = remember { AtomicBoolean(false) }

    val cameraPermissionGranted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.CAMERA,
    ) == PackageManager.PERMISSION_GRANTED

    LaunchedEffect(cameraPermissionGranted) {
        if (!cameraPermissionGranted) {
            errorMessage = "未授予相机权限，无法扫码。可返回手动输入，或在系统设置中开启相机权限。"
        }
    }

    DisposableEffect(Unit) {
        if (!cameraPermissionGranted) {
            onDispose { }
        } else {
            val providerFuture = ProcessCameraProvider.getInstance(context)
            providerFuture.addListener({
                try {
                    val provider = providerFuture.get()
                    val preview = Preview.Builder().build().apply {
                        setSurfaceProvider(previewView.surfaceProvider)
                    }
                    val analysis = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()
                    analysis.setAnalyzer(analysisExecutor) { image ->
                        try {
                            if (!handled.get()) {
                                val text = decodeQrText(image)
                                if (text != null && PairLinks.looksLikePairPayload(text)) {
                                    if (handled.compareAndSet(false, true)) {
                                        mainExecutor.execute { resultCallback(text) }
                                    }
                                }
                            }
                        } catch (_: Throwable) {
                            // 单帧解码失败直接忽略，等下一帧
                        } finally {
                            runCatching { image.close() }
                        }
                    }
                    provider.unbindAll()
                    camera = provider.bindToLifecycle(
                        lifecycleOwner,
                        CameraSelector.DEFAULT_BACK_CAMERA,
                        preview,
                        analysis,
                    )
                } catch (e: Exception) {
                    errorMessage = "相机启动失败：${e.message ?: "未知错误"}"
                }
            }, mainExecutor)

            onDispose {
                handled.set(true)
                runCatching {
                    if (providerFuture.isDone) providerFuture.get().unbindAll()
                }
                runCatching { analysisExecutor.shutdown() }
            }
        }
    }

    BackHandler { onClose() }

    Box(modifier.fillMaxSize().background(Color.Black)) {
        AndroidView(
            factory = { previewView },
            modifier = Modifier.fillMaxSize(),
        )

        // 取景框提示（扫描区域不裁剪，仅视觉引导）
        Box(
            modifier = Modifier
                .align(Alignment.Center)
                .size(260.dp)
                .border(2.dp, Color.White.copy(alpha = 0.85f), RoundedCornerShape(20.dp)),
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Color.Black.copy(alpha = 0.45f))
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onClose) {
                Icon(Icons.Filled.Close, contentDescription = "关闭扫码", tint = Color.White)
            }
            Text(
                "将桌面上的配对二维码放入取景框",
                style = MaterialTheme.typography.bodyMedium,
                color = Color.White,
                modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
            )
            if (camera?.cameraInfo?.hasFlashUnit() == true) {
                IconButton(onClick = {
                    val next = !torchOn
                    torchOn = next
                    runCatching { camera?.cameraControl?.enableTorch(next) }
                }) {
                    Icon(
                        if (torchOn) Icons.Filled.FlashOff else Icons.Filled.FlashOn,
                        contentDescription = if (torchOn) "关闭手电筒" else "打开手电筒",
                        tint = Color.White,
                    )
                }
            }
        }

        errorMessage?.let { message ->
            Surface(
                modifier = Modifier.align(Alignment.BottomCenter).padding(16.dp),
                shape = RoundedCornerShape(16.dp),
                color = MaterialTheme.colorScheme.errorContainer,
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        message,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Spacer(Modifier.width(4.dp))
                        Text(
                            "点击返回即可继续手动输入",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 解码（在分析线程执行）
// ---------------------------------------------------------------------------

private fun decodeQrText(image: ImageProxy): String? {
    val luminance = extractLuminance(image) ?: return null
    return try {
        val source = PlanarYUVLuminanceSource(
            luminance.second,
            luminance.first,
            luminance.third,
            0,
            0,
            luminance.first,
            luminance.third,
            false,
        )
        val bitmap = BinaryBitmap(HybridBinarizer(source))
        val hints = mapOf<DecodeHintType, Any>(
            DecodeHintType.TRY_HARDER to true,
            DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
        )
        QRCodeReader().decode(bitmap, hints).text
    } catch (_: NotFoundException) {
        null
    } catch (_: ChecksumException) {
        null
    } catch (_: FormatException) {
        null
    } catch (_: Throwable) {
        null
    }
}

/** 从 YUV_420_888 的 Y 平面提取灰度并旋转到显示方向，返回 (width, data, height)。 */
private fun extractLuminance(image: ImageProxy): Triple<Int, ByteArray, Int>? {
    val width = image.width
    val height = image.height
    if (width <= 0 || height <= 0) return null
    val yPlane = image.planes.getOrNull(0) ?: return null
    val buffer = yPlane.buffer
    val rowStride = yPlane.rowStride
    val pixelStride = yPlane.pixelStride
    if (rowStride <= 0 || pixelStride <= 0) return null

    val gray = ByteArray(width * height)
    val row = ByteArray(rowStride)
    var written = 0
    for (y in 0 until height) {
        val remaining = buffer.remaining()
        if (remaining <= 0) break
        val bytesToRead = minOf(rowStride, remaining)
        buffer.get(row, 0, bytesToRead)
        var x = 0
        while (x < width && x * pixelStride < bytesToRead) {
            gray[written++] = row[x * pixelStride]
            x++
        }
        if (written >= width * height) break
    }
    if (written < width * height) {
        // 某些设备的 stride 与 width 关系特殊，填充剩余为 0，避免越界
        java.util.Arrays.fill(gray, written, gray.size, 0)
    }

    return when (val rotation = ((image.imageInfo.rotationDegrees % 360) + 360) % 360) {
        90 -> Triple(height, rotate90(gray, width, height), width)
        180 -> Triple(width, rotate180(gray, width, height), height)
        270 -> Triple(height, rotate270(gray, width, height), width)
        else -> Triple(width, gray, height)
    }
}

/** 顺时针旋转 90°：输出尺寸 height × width。 */
private fun rotate90(src: ByteArray, width: Int, height: Int): ByteArray {
    val out = ByteArray(src.size)
    for (y in 0 until height) {
        for (x in 0 until width) {
            out[x * height + (height - 1 - y)] = src[y * width + x]
        }
    }
    return out
}

private fun rotate180(src: ByteArray, width: Int, height: Int): ByteArray {
    val out = ByteArray(src.size)
    for (y in 0 until height) {
        for (x in 0 until width) {
            out[(height - 1 - y) * width + (width - 1 - x)] = src[y * width + x]
        }
    }
    return out
}

/** 顺时针旋转 270°（= 逆时针 90°）：输出尺寸 height × width。 */
private fun rotate270(src: ByteArray, width: Int, height: Int): ByteArray {
    val out = ByteArray(src.size)
    for (y in 0 until height) {
        for (x in 0 until width) {
            out[(width - 1 - x) * height + y] = src[y * width + x]
        }
    }
    return out
}
