package io.nexusops.api.rpc;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

public record RpcRequest(
        @NotBlank
        @Size(max = 64)
        @Pattern(regexp = "[a-z][a-z0-9_]*")
        String action,
        JsonNode payload) {
}
