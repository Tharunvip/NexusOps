package io.nexusops.api.rpc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.headerDoesNotExist;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.nexusops.api.config.SupabaseProperties;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class SupabaseRpcGatewayTest {
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final SupabaseProperties properties = new SupabaseProperties();
    private final RestClient.Builder restClientBuilder = RestClient.builder();
    private MockRestServiceServer server;
    private SupabaseRpcGateway gateway;

    @BeforeEach
    void setUp() {
        properties.setUrl("https://project.supabase.co");
        properties.setAnonKey("publishable-test-key");
        server = MockRestServiceServer.bindTo(restClientBuilder).build();
        gateway = new SupabaseRpcGateway(restClientBuilder, properties);
    }

    @Test
    void forwardsRpcWithTheUserTokenAndPublishableKey() throws Exception {
        ObjectNode payload = objectMapper.createObjectNode().put("page", 2);
        server.expect(requestTo("https://project.supabase.co/rest/v1/rpc/api_call"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header("apikey", "publishable-test-key"))
                .andExpect(header("Authorization", "Bearer user-access-token"))
                .andExpect(content().json("""
                        {"p_action":"list_tickets","p_payload":{"page":2}}
                        """))
                .andRespond(withStatus(HttpStatus.OK)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body("{\"items\":[]}"));

        var response = gateway.call("list_tickets", payload, "user-access-token");

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(new String(response.getBody())).isEqualTo("{\"items\":[]}");
        server.verify();
    }

    @Test
    void forwardsSupabaseAuthorizationFailuresWithoutReplacingTheirResponse() {
        server.expect(requestTo("https://project.supabase.co/rest/v1/rpc/api_call"))
                .andRespond(withStatus(HttpStatus.FORBIDDEN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body("{\"code\":\"42501\",\"message\":\"permission denied\"}"));

        var response = gateway.call("list_tickets", objectMapper.createObjectNode(), "expired-token");

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(new String(response.getBody())).contains("\"permission denied\"");
        server.verify();
    }

    @Test
    void usesOnlyThePublishableKeyForUnauthenticatedRegistrationPreflight() {
        server.expect(requestTo("https://project.supabase.co/rest/v1/rpc/api_call"))
                .andExpect(header("apikey", "publishable-test-key"))
                .andExpect(headerDoesNotExist("Authorization"))
                .andRespond(withStatus(HttpStatus.OK)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body("{\"ok\":true}"));

        var response = gateway.call("preflight_registration", objectMapper.createObjectNode(), null);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        server.verify();
    }

    @Test
    void usesTheAnonymousJwtForUnauthenticatedPreflightWithLegacyKeys() {
        String anonJwt = "header.eyJyb2xlIjoiYW5vbiJ9.signature";
        properties.setAnonKey(anonJwt);
        gateway = new SupabaseRpcGateway(restClientBuilder, properties);
        server.expect(requestTo("https://project.supabase.co/rest/v1/rpc/api_call"))
                .andExpect(header("Authorization", "Bearer " + anonJwt))
                .andRespond(withStatus(HttpStatus.OK)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body("{\"ok\":true}"));

        var response = gateway.call("preflight_registration", objectMapper.createObjectNode(), null);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        server.verify();
    }
}
