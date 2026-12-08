# Team Directory API

The team directory lists everyone in the company and the team they're on. This is its API.

## Base URL and key

```
http://localhost:4010
```

Every call under `/v1/` needs the API key in the `x-api-key` header:

```bash
curl http://localhost:4010/v1/members -H "x-api-key: $TEAM_API_KEY"
```

Without it, or with the wrong one, the API answers `401`.

## Members

A member looks like this:

```json
{ "id": "m_1", "name": "Ada Lovelace", "email": "ada@example.com", "team": "engineering" }
```

`team` is one of `engineering`, `design` or `sales`.

### List members

`GET /v1/members` returns `{ "members": [ … ] }`, in the order they were added.

Add `?team=<team>` to list one team only:

```bash
curl "http://localhost:4010/v1/members?team=sales" -H "x-api-key: $TEAM_API_KEY"
```

### Get a member

`GET /v1/members/{id}` returns one member, or `404` if there's no member with that id.

### Add a member

`POST /v1/members` with a JSON body of `name`, `email` and `team`. It answers `201` with the new member, including its `id`.

```bash
curl -X POST http://localhost:4010/v1/members \
  -H "x-api-key: $TEAM_API_KEY" \
  -H "content-type: application/json" \
  -d '{"name": "Grace Hopper", "email": "grace@example.com", "team": "engineering"}'
```

A missing field, or a team that isn't one of the three, answers `422`.

### Remove a member

`DELETE /v1/members/{id}` answers `204` with no body.

## Errors

Errors are JSON: `{ "error": "<what went wrong>" }`.

| Status | Meaning |
|---|---|
| 400 | The body isn't JSON |
| 401 | Missing or wrong `x-api-key` |
| 404 | No such member, or no such path |
| 405 | That method isn't supported on this path |
| 422 | A required field is missing or wrong |
