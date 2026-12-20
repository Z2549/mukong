package com.mukong.remote.net

import android.content.Context
import android.net.wifi.WifiManager
import android.os.SystemClock
import com.mukong.remote.protocol.DiscoveredDevice
import com.mukong.remote.protocol.Protocol
import com.mukong.remote.protocol.parseDeviceReply
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException

/**
 * 局域网 UDP 广播发现。
 * 向 255.255.255.255 以及各网卡的定向广播地址发送发现请求，收集 unicast 应答。
 */
class DeviceDiscovery(context: Context) {

    private val appContext = context.applicationContext

    suspend fun scanOnce(timeoutMs: Long = 1500L): List<DiscoveredDevice> = withContext(Dispatchers.IO) {
        val found = LinkedHashMap<String, DiscoveredDevice>()
        var socket: DatagramSocket? = null
        var lock: WifiManager.MulticastLock? = null
        try {
            val wifi = appContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            lock = runCatching {
                wifi?.createMulticastLock("mukong-discovery")?.apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }.getOrNull()

            socket = DatagramSocket(null).apply {
                reuseAddress = true
                broadcast = true
                soTimeout = 220
                bind(InetSocketAddress(0))
            }

            val payload = Protocol.DISCOVER_REQUEST.toByteArray(Charsets.UTF_8)
            val targets = collectBroadcastTargets()
            val start = SystemClock.elapsedRealtime()
            val deadline = start + timeoutMs
            val sendSchedule = longArrayOf(0L, 450L, 900L)
            var sendIndex = 0
            val buffer = ByteArray(2048)

            while (SystemClock.elapsedRealtime() < deadline) {
                val now = SystemClock.elapsedRealtime()
                if (sendIndex < sendSchedule.size && now - start >= sendSchedule[sendIndex]) {
                    sendIndex++
                    for (address in targets) {
                        runCatching {
                            socket.send(DatagramPacket(payload, payload.size, address, Protocol.DISCOVERY_PORT))
                        }
                    }
                }
                val packet = DatagramPacket(buffer, buffer.size)
                try {
                    socket.receive(packet)
                } catch (_: SocketTimeoutException) {
                    continue
                } catch (_: Exception) {
                    break
                }
                val host = packet.address?.hostAddress?.substringBefore('%') ?: continue
                val raw = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
                val device = parseDeviceReply(raw, host) ?: continue
                found[device.key] = device
            }
        } catch (_: Exception) {
            // 没有网络或广播受限时返回已发现的结果
        } finally {
            runCatching { socket?.close() }
            runCatching { lock?.release() }
        }
        found.values.sortedWith(compareBy<DiscoveredDevice> { it.name.lowercase() }.thenBy { it.host })
    }

    private fun collectBroadcastTargets(): List<InetAddress> {
        val list = ArrayList<InetAddress>()
        runCatching {
            list.add(InetAddress.getByName("255.255.255.255"))
        }
        runCatching {
            val interfaces = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            for (iface in interfaces) {
                if (!iface.isUp || iface.isLoopback) continue
                for (addr in iface.interfaceAddresses) {
                    val broadcast = addr.broadcast
                    if (broadcast is Inet4Address) list.add(broadcast)
                }
            }
        }
        return list.distinctBy { it.hostAddress ?: it.toString() }
    }
}
