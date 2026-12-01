package io.nexusops.api.rpc;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import io.nexusops.api.config.SupabaseProperties;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

@Service
public class SupabaseRpcGateway {
    private final SupabaseProperties properties;
    private final RestClient restClient;

    public SupabaseRpcGateway(RestClient.Builder restClientBuilder, SupabaseProperties properties) {
        this.properties = properties;
        if (properties.isConfigured()) {
            restClientBuilder.baseUrl(properties.getUrl());
        }
        this.restClient = restClientBuilder.build();
    }

    public ResponseEntity<byte[]> call(String action, JsonNode payload, String accessToken) {
        if (!properties.isConfigured()) {
            throw new SupabaseConfigurationException();
        }

        JsonNode requestPayload = payload == null ? JsonNodeFactory.instance.objectNode() : payload;
        String bearerToken = accessToken != null ? accessToken
                : properties.isJwtKey() ? properties.getAnonKey() : null;
        RestClient.RequestBodySpec request = restClient.post()
                .uri("/rest/v1/rpc/api_call")
                .header("apikey", properties.getAnonKey())
                .contentType(MediaType.APPLICATION_JSON)
                .accept(MediaType.APPLICATION_JSON);
        if (bearerToken != null) {
            request.header(HttpHeaders.AUTHORIZATION, "Bearer " + bearerToken);
        }
        return request.body(Map.of("p_action", action, "p_payload", requestPayload))
                .exchange((httpRequest, response) -> {
                    HttpHeaders headers = new HttpHeaders();
                    MediaType responseType = response.getHeaders().getContentType();
                    if (responseType != null) {
                        headers.setContentType(responseType);
                    }
                    return new ResponseEntity<>(
                            response.getBody().readAllBytes(),
                            headers,
                            response.getStatusCode());
                });
    }
}
