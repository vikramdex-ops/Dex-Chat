package in.co.dexteritydesign.connect;

import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

import okhttp3.OkHttpClient;
import okhttp3.Response;

/**
 * HTTPS to the office hub's self-issued certificate: any certificate is accepted at the TLS layer
 * and then checked against the SHA-256 fingerprint the app pinned on first contact.
 */
final class HubHttp {
    private HubHttp() {}

    static OkHttpClient.Builder pinnedBuilder() throws Exception {
        X509TrustManager acceptAll = PinnedTrust.INSTANCE;
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[] { acceptAll }, new SecureRandom());
        return new OkHttpClient.Builder()
            .sslSocketFactory(ctx.getSocketFactory(), acceptAll)
            .hostnameVerifier((host, session) -> true)
            .addNetworkInterceptor(pinCheck())
            .followRedirects(false);
    }

    /** A request header naming the certificate fingerprint the hub must present (taken off before sending). */
    static final String PIN = "X-Dex-Pin";

    /**
     * Checks the pinned fingerprint once the TLS connection is up and before anything of the request
     * (the bearer token, a file) is written, so a look-alike on the network never receives them.
     */
    static okhttp3.Interceptor pinCheck() {
        return chain -> {
            okhttp3.Request req = chain.request();
            String pin = req.header(PIN);
            if (pin == null) return chain.proceed(req);
            okhttp3.Connection c = chain.connection();
            okhttp3.Handshake h = c == null ? null : c.handshake();
            String got = "";
            try { if (h != null && !h.peerCertificates().isEmpty()) got = fingerprint(h.peerCertificates().get(0)); } catch (Exception ignored) { }
            if (!pin.equals(got)) throw new java.io.IOException("The hub presented an unexpected certificate.");
            return chain.proceed(req.newBuilder().removeHeader(PIN).build());
        };
    }

    /** Same format as Node's X509Certificate.fingerprint256: upper-case hex pairs joined by ':'. */
    static String fingerprint(Certificate cert) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < d.length; i++) {
            if (i > 0) sb.append(':');
            sb.append(String.format("%02X", d[i]));
        }
        return sb.toString();
    }

    static String peerFingerprint(Response res) throws Exception {
        if (res.handshake() == null || res.handshake().peerCertificates().isEmpty()) return "";
        return fingerprint(res.handshake().peerCertificates().get(0));
    }

    static OkHttpClient longPoll() throws Exception {
        return pinnedBuilder().connectTimeout(10, TimeUnit.SECONDS).readTimeout(75, TimeUnit.SECONDS).build();
    }
}
