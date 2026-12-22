package com.mukong.remote.net

import java.net.Inet4Address
import java.net.NetworkInterface

/** 枚举手机在当前局域网可被电脑访问的 IPv4 地址（给浏览器扩展填写的“手机地址”）。 */
object NetAddresses {

    fun localIpv4(): List<String> {
        val found = ArrayList<Pair<Int, String>>()
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces() ?: return emptyList()
            while (ifaces.hasMoreElements()) {
                val nif = ifaces.nextElement()
                if (!nif.isUp || nif.isLoopback) continue
                val name = nif.name.lowercase()
                if (name.startsWith("lo") || name.startsWith("dummy") || name.startsWith("tun") || name.startsWith("ppp")) continue
                val priority = when {
                    name.startsWith("wlan") || name.contains("wifi") -> 0
                    name.startsWith("eth") || name.startsWith("en") -> 1
                    name.startsWith("ap") || name.startsWith("swlan") || name.contains("hotspot") -> 2
                    name.startsWith("rmnet") || name.startsWith("ccmni") -> 9 // 移动数据通常不能被局域网电脑访问，排最后
                    else -> 3
                }
                val addrs = nif.inetAddresses
                while (addrs.hasMoreElements()) {
                    val a = addrs.nextElement()
                    if (a !is Inet4Address || a.isLoopbackAddress) continue
                    val host = a.hostAddress ?: continue
                    if (!a.isSiteLocalAddress) continue // 排除 169.254 链路本地与公网地址
                    found.add(priority to host)
                }
            }
        } catch (_: Exception) {
            return emptyList()
        }
        return found
            .sortedWith(compareBy<Pair<Int, String>> { it.first }.thenBy { it.second })
            .map { it.second }
            .distinct()
    }
}
