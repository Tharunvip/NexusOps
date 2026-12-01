package io.nexusops.api.config;

import java.nio.charset.StandardCharsets;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.Base64;
import java.util.regex.Pattern;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "nexusops.supabase")
public class SupabaseProperties {
    private static final Pattern SERVICE_ROLE_CLAIM =
            Pattern.compile("\"role\"\\s*:\\s*\"service_role\"", Pattern.CASE_INSENSITIVE);

    private String url = "";
    private String anonKey = "";

    public String getUrl() {
        return url;
    }

    public void setUrl(String url) {
        this.url = url == null ? "" : url.trim();
    }

    public String getAnonKey() {
        return anonKey;
    }

    public void setAnonKey(String anonKey) {
        this.anonKey = anonKey == null ? "" : anonKey.trim();
    }

    public boolean isConfigured() {
        if (url.isBlank() || anonKey.isBlank() || isPrivilegedKey(anonKey)) {
            return false;
        }
        try {
            URI uri = new URI(url);
            return ("https".equals(uri.getScheme()) || "http".equals(uri.getScheme()))
                    && uri.getHost() != null
                    && uri.getUserInfo() == null
                    && uri.getQuery() == null
                    && uri.getFragment() == null;
        } catch (URISyntaxException exception) {
            return false;
        }
    }

    public boolean isJwtKey() {
        return anonKey.split("\\.").length == 3;
    }

    private boolean isPrivilegedKey(String key) {
        if (key.startsWith("sb_secret_") || key.toLowerCase().contains("service_role")) {
            return true;
        }
        String[] parts = key.split("\\.");
        if (parts.length != 3) {
            return false;
        }
        try {
            String claims = new String(Base64.getUrlDecoder().decode(parts[1]), StandardCharsets.UTF_8);
            return SERVICE_ROLE_CLAIM.matcher(claims).find();
        } catch (IllegalArgumentException exception) {
            return true;
        }
    }
}
