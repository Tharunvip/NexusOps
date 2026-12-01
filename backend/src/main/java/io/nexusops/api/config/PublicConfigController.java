package io.nexusops.api.config;

import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api")
public class PublicConfigController {
    private final SupabaseProperties properties;

    public PublicConfigController(SupabaseProperties properties) {
        this.properties = properties;
    }

    @GetMapping("/config")
    public Map<String, String> config() {
        if (!properties.isConfigured()) {
            return Map.of("supabaseUrl", "", "supabaseAnonKey", "");
        }
        return Map.of("supabaseUrl", properties.getUrl(), "supabaseAnonKey", properties.getAnonKey());
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        return Map.of("status", "ok", "supabaseConfigured", properties.isConfigured());
    }
}
