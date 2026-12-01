package io.nexusops.api.rpc;

import jakarta.validation.Valid;
import java.util.regex.Pattern;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.HttpStatus;

@RestController
@RequestMapping("/api")
public class RpcController {
    private static final Pattern BEARER_TOKEN = Pattern.compile("^Bearer\\s+([^\\s]+)$");

    private final SupabaseRpcGateway gateway;

    public RpcController(SupabaseRpcGateway gateway) {
        this.gateway = gateway;
    }

    @PostMapping("/rpc")
    public ResponseEntity<byte[]> call(
            @Valid @RequestBody RpcRequest request,
            @RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String authorization) {
        if (request.payload() != null && !request.payload().isObject()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "The RPC payload must be a JSON object.");
        }
        var matcher = authorization == null ? null : BEARER_TOKEN.matcher(authorization);
        if (matcher == null || !matcher.matches()) {
            if ("preflight_registration".equals(request.action()) && authorization == null) {
                return gateway.call(request.action(), request.payload(), null);
            }
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "A Supabase access token is required.");
        }
        return gateway.call(request.action(), request.payload(), matcher.group(1));
    }
}
