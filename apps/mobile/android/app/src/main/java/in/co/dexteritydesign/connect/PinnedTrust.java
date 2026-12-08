package in.co.dexteritydesign.connect;

import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.List;

import javax.net.ssl.X509TrustManager;

/**
 * Accepts the office hub's self-issued certificate at the TLS layer; the caller then checks its
 * SHA-256 fingerprint against the one the app pinned (HubHttp, DexNativePlugin, the session code).
 *
 * The three-argument checkServerTrusted is what Android's X509TrustManagerExtensions looks for.
 * Without it OkHttp cleans the peer's chain against getAcceptedIssuers() (none), finds no trusted
 * root for a self-signed certificate, and reports no peer certificates at all: every fingerprint
 * then reads "", so pinned WebSockets and downloads to the hub fail. The class is public because
 * the extensions call that method by reflection.
 */
public final class PinnedTrust implements X509TrustManager {
    public static final PinnedTrust INSTANCE = new PinnedTrust();

    private PinnedTrust() {}

    @Override public void checkClientTrusted(X509Certificate[] chain, String authType) {}
    @Override public void checkServerTrusted(X509Certificate[] chain, String authType) {}
    @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }

    /** The chain as the hub sent it (its leaf is what gets pinned). */
    public List<X509Certificate> checkServerTrusted(X509Certificate[] chain, String authType, String host) {
        return Arrays.asList(chain);
    }
}
