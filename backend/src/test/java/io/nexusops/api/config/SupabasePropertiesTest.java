package io.nexusops.api.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.jupiter.api.Test;

class SupabasePropertiesTest {
    @Test
    void acceptsOnlyAValidProjectUrlAndNonPrivilegedKey() {
        SupabaseProperties properties = new SupabaseProperties();
        properties.setUrl("https://project.supabase.co");
        properties.setAnonKey("publishable-test-key");

        assertThat(properties.isConfigured()).isTrue();
    }

    @Test
    void neverPublishesAServiceRoleJwtAsBrowserConfiguration() {
        String claims = Base64.getUrlEncoder().withoutPadding()
                .encodeToString("{\"role\":\"service_role\"}".getBytes(StandardCharsets.UTF_8));
        SupabaseProperties properties = new SupabaseProperties();
        properties.setUrl("https://project.supabase.co");
        properties.setAnonKey("header." + claims + ".signature");

        assertThat(properties.isConfigured()).isFalse();
    }

    @Test
    void rejectsMalformedUrlsAndSecretKeyFormats() {
        SupabaseProperties properties = new SupabaseProperties();
        properties.setUrl("https://user:password@project.supabase.co");
        properties.setAnonKey("publishable-test-key");

        assertThat(properties.isConfigured()).isFalse();

        properties.setUrl("https://project.supabase.co");
        properties.setAnonKey("sb_secret_private");

        assertThat(properties.isConfigured()).isFalse();
    }

    @Test
    void doesNotReturnAServiceRoleKeyFromPublicConfiguration() {
        String claims = Base64.getUrlEncoder().withoutPadding()
                .encodeToString("{\"role\":\"service_role\"}".getBytes(StandardCharsets.UTF_8));
        SupabaseProperties properties = new SupabaseProperties();
        properties.setUrl("https://project.supabase.co");
        properties.setAnonKey("header." + claims + ".signature");

        assertThat(new PublicConfigController(properties).config())
                .containsEntry("supabaseUrl", "")
                .containsEntry("supabaseAnonKey", "");
    }
}
