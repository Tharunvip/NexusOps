package io.nexusops.api.rpc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.mockito.ArgumentMatchers.isNull;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.ResponseEntity;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class RpcControllerTest {
    private final SupabaseRpcGateway gateway = org.mockito.Mockito.mock(SupabaseRpcGateway.class);
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.standaloneSetup(new RpcController(gateway))
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    @Test
    void rejectsRequestsWithoutBearerToken() throws Exception {
        mvc.perform(post("/api/rpc")
                        .contentType("application/json")
                        .content("{\"action\":\"bootstrap\",\"payload\":{}}"))
                .andExpect(status().isUnauthorized());

        verifyNoInteractions(gateway);
    }

    @Test
    void permitsOnlyTheRegistrationPreflightWithoutAUserSession() throws Exception {
        when(gateway.call(eq("preflight_registration"), org.mockito.ArgumentMatchers.any(), isNull()))
                .thenReturn(ResponseEntity.ok("{\"ok\":true}".getBytes()));

        mvc.perform(post("/api/rpc")
                        .contentType("application/json")
                        .content("{\"action\":\"preflight_registration\",\"payload\":{}}"))
                .andExpect(status().isOk());

        verify(gateway).call(eq("preflight_registration"), org.mockito.ArgumentMatchers.any(), isNull());
    }

    @Test
    void validatesActionsBeforeForwarding() throws Exception {
        mvc.perform(post("/api/rpc")
                        .header("Authorization", "Bearer user-token")
                        .contentType("application/json")
                        .content("{\"action\":\"DROP TABLE users\",\"payload\":{}}"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(gateway);
    }

    @Test
    void rejectsNonObjectPayloads() throws Exception {
        mvc.perform(post("/api/rpc")
                        .header("Authorization", "Bearer user-token")
                        .contentType("application/json")
                        .content("{\"action\":\"bootstrap\",\"payload\":[]}"))
                .andExpect(status().isBadRequest());

        verifyNoInteractions(gateway);
    }

    @Test
    void forwardsOnlyTheUserAccessToken() throws Exception {
        when(gateway.call(eq("bootstrap"), org.mockito.ArgumentMatchers.any(), eq("user-token")))
                .thenReturn(ResponseEntity.ok("{\"authenticated\":true}".getBytes()));

        var result = mvc.perform(post("/api/rpc")
                        .header("Authorization", "Bearer user-token")
                        .contentType("application/json")
                        .content("{\"action\":\"bootstrap\",\"payload\":{\"page\":1}}"))
                .andExpect(status().isOk())
                .andReturn();

        assertThat(result.getResponse().getContentAsString()).contains("\"authenticated\":true");
        verify(gateway).call(eq("bootstrap"), org.mockito.ArgumentMatchers.any(), eq("user-token"));
    }
}
