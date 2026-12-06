# Debugging resume analysis

Production API logs are in CloudWatch log group `/aws/lambda/find-jobs-api` in
`us-east-1`. Watch a reproduction with:

```sh
aws logs tail /aws/lambda/find-jobs-api --region us-east-1 --since 10m --follow
```

Each GET or POST to `/api/match` records a `resume_match_request` event with its
Lambda `requestId`, method, status, outcome, and elapsed milliseconds. This includes
handled failures before a model call and successful cached results.

An analysis that calls Jev also records:

- `jev_assessment_started`, followed by `jev_assessment_completed` or
  `jev_assessment_failed` (including validation of the returned assessment).
- `jev_attempt_started` and `jev_attempt_completed` with attempt number, provider
  HTTP status, and elapsed milliseconds; a transport failure has no HTTP response.
- `jev_retry` for rate limits or overload, including the retry delay.
- `jev_request_completed` or `jev_request_failed` with total elapsed milliseconds,
  attempt count, provider HTTP status when available, and a safe failure category.

`callId` connects events within a Jev call. `requestId` connects them to the Lambda
request and the response's existing `x-amzn-requestid` header. Scraper calls use the
same Jev request logs in GitHub Actions, but have no Lambda request ID.

A `jev_provider_diagnostic` event can confirm `max_tokens_exceeded` after the
HTTP 400 failure. Correlate it by call ID. This diagnostic is best effort, and
calls using it only for logging return immediately. Assessments that need to
decide whether to split allow up to 250 ms to identify the token limit.

Categories distinguish timeout, network, authentication, rate_limit, overloaded,
provider_http, invalid_json, invalid_assessment, no_requirements, not_configured,
request_preparation, and unexpected failures. The absence of Jev events does not
prove a model outage: inspect the API outcome for authentication/validation errors
or a cached result, and check whether the request reached Lambda at all.

Failed assessments include requirement and résumé passage counts when the request was prepared.
To match a known public posting, compare the first 16 hex characters of the SHA-256
digest of its exact job ID (UTF-8, no trailing newline) with `jobFingerprint`.

The daily check is refunded to the UTC day it was taken. A token-limit response
can lead to smaller batches under the same request ID. HTTP-successful provider calls, even those with unreadable bodies,
count toward the per-instance hourly budget. An account can use up to a quarter
of that pool for unfinished fallback work. Saving the complete analysis releases
those account reservations. A save failure refunds the original daily check.
Until the UTC hour changes, the same warm API instance can retry saving the
validated result without another model call. Each retry checks résumé ownership. Paid work in failed analyses stays counted
until the hour changes.

The new structured events do not include resumes, job text, prompts, provider
responses, API keys, cookies, account IDs, scores, or raw provider error messages.
