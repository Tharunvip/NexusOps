package io.nexusops.api.rpc;

public class SupabaseConfigurationException extends RuntimeException {
    public SupabaseConfigurationException() {
        super("Supabase is not configured on the server.");
    }
}
