type ResendError = {
    name: string;
    message: string;
    statusCode: number | null;
};

const RETRYABLE_ERRORS = new Set<string>([
    "concurrent_idempotent_requests",
    "resource_locked",
    "rate_limit_exceeded",
    "application_error",
    "internal_server_error",
    "dns_lookup_failed",
    "service_unavailable",
]);

const NON_RETRYABLE_ERRORS = new Set<string>([
    "invalid_idempotency_key",
    "validation_error",
    "missing_api_key",
    "restricted_api_key",
    "invalid_api_key",
    "email_above_quota",
    "invalid_permission",
    "suspended_api_key",
    "not_found",
    "method_not_allowed",
    "invalid_idempotent_request",
    "invalid_attachment",
    "invalid_parameter",
    "missing_required_field",
    "missing_required_parameter",
    "invalid_from_address",
    "invalid_access",
    "invalid_region",
    "security_error",
    "forge_not_enabled",
    "forge_unavailable",
    "return_path_unavailable",
    "daily_quota_exceeded",
    "daily_search_quota_exceeded",
    "monthly_quota_exceeded",
]);

const RETRYABLE_STATUS_CODES = new Set<number>([
    408, // Request timeout
    429, // Rate limit
    500, // Internal server error
    502, // Bad gateway
    503, // Service unavailable
    504, // Gateway timeout
]);

export function isRetryableError(
    error: ResendError | null | undefined
): boolean {
    if (!error) return false;

    // 1. Known permanent or quota-related errors
    if (NON_RETRYABLE_ERRORS.has(error.name)) {
        return false;
    }

    // 2. Known permanent HTTP client errors
    const status = error.statusCode;

    if (
        status != null &&
        status >= 400 &&
        status < 500 &&
        ![408, 409, 429].includes(status)
    ) {
        return false;
    }

    // 3. Known transient errors
    if (RETRYABLE_ERRORS.has(error.name)) {
        return true;
    }

    // 4. HTTP status fallback
    if (status != null) {
        return RETRYABLE_STATUS_CODES.has(status);
    }

    // 5. Unknown error — fail conservatively
    return false;
}