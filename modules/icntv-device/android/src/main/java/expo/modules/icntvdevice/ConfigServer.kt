package expo.modules.icntvdevice

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.BindException
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Mini serveur HTTP (réseau local uniquement) pour configurer une playlist
 * depuis le navigateur d'un smartphone :
 *  - GET  /?t=<jeton>       → formulaire HTML (fourni par le JS)
 *  - POST /submit?t=<jeton> → champs x-www-form-urlencoded transmis au JS
 *
 * Le jeton aléatoire est requis pour chaque requête ; les
 * requêtes trop volumineuses sont refusées.
 */
class ConfigServer(
  private val formHtml: String,
  private val doneHtml: String,
  private val onSubmit: (Map<String, String>) -> Unit,
) {
  /** 10 caractères sans ambiguïté (≈ 50 bits) : URL courte, saisissable à la main. */
  val token: String = SecureRandom().let { rng ->
    (1..TOKEN_LENGTH).map { TOKEN_ALPHABET[rng.nextInt(TOKEN_ALPHABET.length)] }.joinToString("")
  }

  private var socket: ServerSocket? = null
  @Volatile private var running = false

  /** Démarre sur `preferredPort` (ou un port libre) ; renvoie le port utilisé. */
  fun start(preferredPort: Int): Int {
    val server = try {
      ServerSocket().apply { reuseAddress = true; bind(InetSocketAddress(preferredPort)) }
    } catch (e: BindException) {
      ServerSocket(0)
    }
    socket = server
    running = true
    Thread({
      while (running) {
        val client = try {
          server.accept()
        } catch (e: SocketException) {
          break // fermé par stop()
        }
        Thread({ handle(client) }, "icntv-config-client").apply { isDaemon = true }.start()
      }
    }, "icntv-config-server").apply { isDaemon = true }.start()
    return server.localPort
  }

  fun stop() {
    running = false
    try {
      socket?.close()
    } catch (ignored: Exception) {
    }
    socket = null
  }

  private fun handle(client: Socket) {
    client.use { s ->
      try {
        s.soTimeout = 10_000
        val input = s.getInputStream()
        val head = readHead(input) ?: return respond(s, 400, "text/plain", "Bad request")
        val lines = head.split("\r\n")
        val parts = lines.first().split(" ")
        if (parts.size < 2) return respond(s, 400, "text/plain", "Bad request")
        val method = parts[0].uppercase()
        val target = parts[1]
        val path = target.substringBefore('?')
        val query = parseForm(target.substringAfter('?', ""))

        if (path != "/" && path != "/index.html" && path != "/submit") {
          return respond(s, 404, "text/plain", "Not found") // favicon.ico, etc.
        }
        if (!tokenMatches(query["t"])) {
          return respond(s, 403, "text/plain; charset=utf-8", "Lien expiré : rescannez le QR code sur la TV.")
        }

        when {
          method == "GET" && (path == "/" || path == "/index.html") ->
            respond(s, 200, "text/html; charset=utf-8", formHtml.replace("{{TOKEN}}", token))

          method == "POST" && path == "/submit" -> {
            val length = lines
              .firstOrNull { it.startsWith("content-length:", ignoreCase = true) }
              ?.substringAfter(':')?.trim()?.toIntOrNull() ?: 0
            if (length <= 0 || length > MAX_BODY) {
              return respond(s, 413, "text/plain", "Payload too large")
            }
            val body = readExactly(input, length)
              ?: return respond(s, 400, "text/plain", "Bad request")
            val fields = parseForm(String(body, Charsets.UTF_8)) - "t"
            onSubmit(fields)
            respond(s, 200, "text/html; charset=utf-8", doneHtml)
          }

          else -> respond(s, 404, "text/plain", "Not found")
        }
      } catch (ignored: Exception) {
        // Client déconnecté / délai dépassé : rien à faire.
      }
    }
  }

  @Volatile private var failures = 0

  /** Insensible à la casse (saisie manuelle) ; verrouillé après trop d'échecs. */
  private fun tokenMatches(candidate: String?): Boolean {
    if (failures >= MAX_FAILURES) return false
    val ok = candidate != null &&
      MessageDigest.isEqual(candidate.trim().lowercase().toByteArray(), token.toByteArray())
    if (!ok) failures++
    return ok
  }

  /** Lit les en-têtes jusqu'à la ligne vide (CRLF CRLF). */
  private fun readHead(input: InputStream): String? {
    val buffer = ByteArrayOutputStream()
    var matched = 0
    while (buffer.size() < MAX_HEAD) {
      val b = input.read()
      if (b < 0) return null
      buffer.write(b)
      matched = when {
        (matched == 0 || matched == 2) && b == '\r'.code -> matched + 1
        (matched == 1 || matched == 3) && b == '\n'.code -> matched + 1
        b == '\r'.code -> 1
        else -> 0
      }
      if (matched == 4) return buffer.toString("ISO-8859-1").trimEnd()
    }
    return null
  }

  private fun readExactly(input: InputStream, length: Int): ByteArray? {
    val data = ByteArray(length)
    var offset = 0
    while (offset < length) {
      val n = input.read(data, offset, length - offset)
      if (n < 0) return null
      offset += n
    }
    return data
  }

  private fun parseForm(encoded: String): Map<String, String> =
    encoded.split('&').filter { it.isNotEmpty() }.associate { pair ->
      val key = pair.substringBefore('=')
      val value = pair.substringAfter('=', "")
      decode(key) to decode(value)
    }

  private fun decode(value: String): String =
    try {
      URLDecoder.decode(value, "UTF-8")
    } catch (ignored: Exception) {
      value
    }

  private fun respond(s: Socket, status: Int, type: String, body: String) {
    val bytes = body.toByteArray(Charsets.UTF_8)
    val reason = when (status) {
      200 -> "OK"
      400 -> "Bad Request"
      403 -> "Forbidden"
      404 -> "Not Found"
      else -> "Payload Too Large"
    }
    val header = "HTTP/1.1 $status $reason\r\n" +
      "Content-Type: $type\r\n" +
      "Content-Length: ${bytes.size}\r\n" +
      "Cache-Control: no-store\r\n" +
      "Referrer-Policy: no-referrer\r\n" +
      "Connection: close\r\n\r\n"
    val out = s.getOutputStream()
    out.write(header.toByteArray(Charsets.ISO_8859_1))
    out.write(bytes)
    out.flush()
  }

  private companion object {
    const val MAX_HEAD = 8 * 1024
    const val MAX_BODY = 16 * 1024
    const val TOKEN_LENGTH = 10
    const val MAX_FAILURES = 50
    const val TOKEN_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
  }
}
