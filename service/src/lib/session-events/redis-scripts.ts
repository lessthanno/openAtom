import { EMPTY_FILE_DIFF_SENTINEL } from "./event-codec";

export const publishScript = `
local payload = cjson.decode(ARGV[2])
if ARGV[4] ~= "" then
  local rawTurn = redis.call("GET", KEYS[3])
  if not rawTurn then
    return 0
  end
  local ok, turn = pcall(cjson.decode, rawTurn)
  if not ok or turn.active ~= true or turn.turnId ~= ARGV[4] then
    return 0
  end
  -- Persist the adjusted timer alongside the first post-answer event so
  -- reconnect and status polling cannot revert it to the wall clock.
  if type(payload.turnStartedAt) == "number" and payload.turnStartedAt > (turn.workStartedAt or turn.startedAt or 0) then
    turn.workStartedAt = payload.turnStartedAt
    redis.call("SET", KEYS[3], cjson.encode(turn), "KEEPTTL")
  end
end
local seq = redis.call("INCR", KEYS[1])
if ARGV[4] ~= "" then
  local projectedFiles = nil
  local projectedEmpty = false
  local authoritative = false
  if payload.fileDiff ~= nil then
    if payload.fileDiff.${EMPTY_FILE_DIFF_SENTINEL} == true then
      projectedFiles = {}
      projectedEmpty = true
    else
      projectedFiles = payload.fileDiff
    end
    authoritative = true
  elseif payload.checkpoint and payload.checkpoint.fileDiff ~= nil then
    if payload.checkpoint.fileDiff.${EMPTY_FILE_DIFF_SENTINEL} == true then
      projectedFiles = {}
      projectedEmpty = true
    else
      projectedFiles = payload.checkpoint.fileDiff
    end
    authoritative = true
  elseif payload.fileEdit and payload.fileEdit.path then
    projectedFiles = {}
    local rawProjection = redis.call("GET", KEYS[5])
    if rawProjection then
      local projectionOk, projection = pcall(cjson.decode, rawProjection)
      if projectionOk and projection.turnId == ARGV[4] and projection.fileDiff then
        if projection.final == true then
          projectedFiles = nil
        else
          authoritative = projection.authoritative == true
          projectedFiles = projection.fileDiff
          projectedEmpty = projection.emptyFileDiff == true
        end
      end
    end
    if projectedFiles then
      local found = false
      for _, file in ipairs(projectedFiles) do
        if file.path == payload.fileEdit.path then
          found = true
          break
        end
      end
      if not found then
        table.insert(projectedFiles, { path = payload.fileEdit.path, action = "Edited", additions = 0, deletions = 0 })
        projectedEmpty = false
      end
    end
  end
  if projectedFiles then
    local existingFinal = false
    local rawProjection = redis.call("GET", KEYS[5])
    if rawProjection then
      local projectionOk, projection = pcall(cjson.decode, rawProjection)
      existingFinal = projectionOk and projection.turnId == ARGV[4] and projection.final == true
    end
    if not existingFinal then
      redis.call(
        "SET",
        KEYS[5],
        cjson.encode({ turnId = ARGV[4], fileDiff = projectedFiles, emptyFileDiff = projectedEmpty, authoritative = authoritative, final = false, revision = seq }),
        "EX",
        ARGV[3]
      )
    end
  end
end
redis.call("XADD", KEYS[2], "MAXLEN", "~", ARGV[1], "*", "id", seq, "data", ARGV[2])
redis.call("EXPIRE", KEYS[1], ARGV[3])
redis.call("EXPIRE", KEYS[2], ARGV[3])
redis.call("PUBLISH", KEYS[4], cjson.encode({ id = seq, data = payload }))
return seq
`;

export const beginTurnScript = `
local written = redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2], "NX")
if not written then
  return 0
end
redis.call("DEL", KEYS[2])
return 1
`;

export const persistTurnProjectionScript = `
local rawTurn = redis.call("GET", KEYS[1])
if not rawTurn then
  return 0
end
local ok, turn = pcall(cjson.decode, rawTurn)
if not ok or turn.active ~= true or turn.turnId ~= ARGV[1] then
  return 0
end
local rawProjection = redis.call("GET", KEYS[2])
if rawProjection then
  local projectionOk, projection = pcall(cjson.decode, rawProjection)
  if projectionOk and projection.turnId == ARGV[1] and projection.final == true and ARGV[4] ~= "1" then
    return 0
  end
end
redis.call("SET", KEYS[2], ARGV[2], "EX", ARGV[3])
return 1
`;

export const finalizeTurnScript = `
local rawTurn = redis.call("GET", KEYS[3])
if not rawTurn then
  return 0
end

if ARGV[6] ~= "" then
  if rawTurn ~= ARGV[6] then
    return 0
  end
else
  local ok, turn = pcall(cjson.decode, rawTurn)
  if not ok or turn.active ~= true or turn.turnId ~= ARGV[4] or turn.ownerInstanceId ~= ARGV[5] then
    return 0
  end
end

local seq = redis.call("INCR", KEYS[1])
local payload = cjson.decode(ARGV[2])
if payload.fileDiff == nil then
  local rawProjection = redis.call("GET", KEYS[6])
  if rawProjection then
    local projectionOk, projection = pcall(cjson.decode, rawProjection)
    if projectionOk and projection.turnId == ARGV[4] and projection.fileDiff ~= nil then
      if projection.emptyFileDiff == true then
        payload.fileDiff = { ${EMPTY_FILE_DIFF_SENTINEL} = true }
      else
        payload.fileDiff = projection.fileDiff
      end
    end
  end
end
local encoded = cjson.encode(payload)
redis.call("XADD", KEYS[2], "MAXLEN", "~", ARGV[1], "*", "id", seq, "data", encoded)
redis.call("EXPIRE", KEYS[1], ARGV[3])
redis.call("EXPIRE", KEYS[2], ARGV[3])
redis.call("DEL", KEYS[3], KEYS[4], KEYS[6])
redis.call("PUBLISH", KEYS[5], cjson.encode({ id = seq, data = payload }))
return seq
`;

export const forceTerminalScript = `
local previous = redis.call("GET", KEYS[5])
if previous then
  local forcedResult = cjson.decode(previous)
  return {"CACHED", forcedResult.completionSeq, forcedResult.completionEncoded, forcedResult.terminalSeq, forcedResult.terminalEncoded}
end

local activeLifecycleId = redis.call("HGET", KEYS[6], "sandboxId")
if not activeLifecycleId or activeLifecycleId ~= ARGV[5] then
  return {"FENCED", 0, "", 0, ""}
end

local rawTurn = redis.call("GET", KEYS[3])
local expectedTurnId = ARGV[6]
local turn = nil
if expectedTurnId ~= "" then
  if not rawTurn then
    return {"FENCED", 0, "", 0, ""}
  end
  local ok, decodedTurn = pcall(cjson.decode, rawTurn)
  if not ok or decodedTurn.active ~= true or decodedTurn.turnId ~= expectedTurnId then
    return {"FENCED", 0, "", 0, ""}
  end
  turn = decodedTurn
elseif rawTurn then
  local ok, decodedTurn = pcall(cjson.decode, rawTurn)
  if not ok or decodedTurn.active == true then
    return {"FENCED", 0, "", 0, ""}
  end
end

local payload = cjson.decode(ARGV[2])
payload.lifecycleId = ARGV[5]
if expectedTurnId ~= "" then
  payload.turnId = expectedTurnId
end
local completionSeq = 0
local completionEncoded = ""
if turn then
    if payload.fileDiff == nil then
      local rawProjection = redis.call("GET", KEYS[7])
      if rawProjection then
        local projectionOk, projection = pcall(cjson.decode, rawProjection)
        if projectionOk and projection.turnId == expectedTurnId and projection.fileDiff ~= nil then
          if projection.emptyFileDiff == true then
            payload.fileDiff = { ${EMPTY_FILE_DIFF_SENTINEL} = true }
          else
            payload.fileDiff = projection.fileDiff
          end
        end
      end
    end
    local summary = payload.summary
    if summary == nil or summary == "" then
      summary = payload.message .. " The full activity history and saved work are preserved."
    end
    local completion = {
      type = "turn_completed",
      __turnEnd = true,
      sessionTerminalFollows = true,
      terminalStatus = "failed",
      error = payload.message,
      summary = summary,
      turnId = expectedTurnId,
      lifecycleId = ARGV[5],
      turnStartedAt = turn.workStartedAt or turn.startedAt
    }
    if turn.startedAt then
      completion.durationMs = math.max(0, tonumber(ARGV[4]) - tonumber(turn.workStartedAt or turn.startedAt))
    end
    if payload.fileDiff then
      completion.fileDiff = payload.fileDiff
    end
    completionEncoded = cjson.encode(completion)
    completionSeq = redis.call("INCR", KEYS[1])
    redis.call("XADD", KEYS[2], "MAXLEN", "~", ARGV[1], "*", "id", completionSeq, "data", completionEncoded)
    redis.call("PUBLISH", KEYS[4], cjson.encode({ id = completionSeq, data = completion }))
end

local terminalEncoded = cjson.encode(payload)
local terminalSeq = redis.call("INCR", KEYS[1])
redis.call("XADD", KEYS[2], "MAXLEN", "~", ARGV[1], "*", "id", terminalSeq, "data", terminalEncoded)
redis.call("EXPIRE", KEYS[1], ARGV[3])
redis.call("EXPIRE", KEYS[2], ARGV[3])
if expectedTurnId ~= "" then
  redis.call("DEL", KEYS[3], KEYS[7])
end
local forcedResult = {
  completionSeq = completionSeq,
  completionEncoded = completionEncoded,
  terminalSeq = terminalSeq,
  terminalEncoded = terminalEncoded
}
redis.call("SET", KEYS[5], cjson.encode(forcedResult), "EX", ARGV[3])
redis.call("PUBLISH", KEYS[4], cjson.encode({ id = terminalSeq, data = payload }))
return {"WRITTEN", completionSeq, completionEncoded, terminalSeq, terminalEncoded}
`;

export const refreshHeartbeatScript = `
local rawTurn = redis.call("GET", KEYS[1])
if not rawTurn then
  return 0
end
local ok, turn = pcall(cjson.decode, rawTurn)
if not ok or turn.active ~= true or turn.turnId ~= ARGV[1] or turn.ownerInstanceId ~= ARGV[2] then
  return 0
end
turn.heartbeatAt = tonumber(ARGV[3])
redis.call("SET", KEYS[1], cjson.encode(turn), "EX", ARGV[4])
return 1
`;

export const readLogSnapshotScript = `
local seq = redis.call("GET", KEYS[1]) or "0"
local events = redis.call("XRANGE", KEYS[2], "-", "+")
local rawTurn = redis.call("GET", KEYS[3]) or ""
return {seq, rawTurn, events}
`;

export const readTurnCancellationEnvelopeScript = `
local rawTurn = redis.call("GET", KEYS[1])
if not rawTurn then
  return {0, 0}
end
local ok, turn = pcall(cjson.decode, rawTurn)
if not ok or turn.active ~= true or turn.turnId ~= ARGV[1] then
  return {0, 0}
end
local cancelling = redis.call("EXISTS", KEYS[2])
return {1, cancelling}
`;
