export const deleteSessionIfCurrentScript = `
local currentLifecycleId = redis.call("HGET", KEYS[1], "sandboxId")
if not currentLifecycleId or currentLifecycleId ~= ARGV[1] then
  return 0
end
if redis.call("EXISTS", KEYS[2]) == 1 then
  return 0
end
redis.call("DEL", KEYS[1])
redis.call("ZREM", KEYS[3], ARGV[2])
if ARGV[3] ~= "" then
  redis.call("ZREM", KEYS[4], ARGV[2])
end
return 1
`;

export const markSessionStateIfCurrentScript = `
local currentLifecycleId = redis.call("HGET", KEYS[1], "sandboxId")
if not currentLifecycleId or currentLifecycleId ~= ARGV[1] then
  return 0
end
redis.call("HSET", KEYS[1], "state", ARGV[2], "lastActiveAt", ARGV[3])
redis.call("EXPIRE", KEYS[1], ARGV[4])
return 1
`;

export const touchSessionIfCurrentScript = `
local currentLifecycleId = redis.call("HGET", KEYS[1], "sandboxId")
if not currentLifecycleId or currentLifecycleId ~= ARGV[1] then
  return 0
end
redis.call("HSET", KEYS[1], "lastActiveAt", ARGV[2])
redis.call("EXPIRE", KEYS[1], ARGV[3])
return 1
`;

export const setPrebuildPassedIfCurrentScript = `
local currentLifecycleId = redis.call("HGET", KEYS[1], "sandboxId")
if not currentLifecycleId or currentLifecycleId ~= ARGV[1] then
  return 0
end
if ARGV[2] == "" then
  redis.call("HDEL", KEYS[1], "prebuildPassed")
else
  redis.call("HSET", KEYS[1], "prebuildPassed", ARGV[2])
end
redis.call("HSET", KEYS[1], "lastActiveAt", ARGV[3])
redis.call("EXPIRE", KEYS[1], ARGV[4])
return 1
`;

export const updateSessionRuntimeIfCurrentScript = `
local currentLifecycleId = redis.call("HGET", KEYS[1], "sandboxId")
if not currentLifecycleId or currentLifecycleId ~= ARGV[1] then
  return 0
end
redis.call(
  "HSET",
  KEYS[1],
  "sandboxId", ARGV[2],
  "previewUrl", ARGV[3],
  "workDir", ARGV[4],
  "state", ARGV[5],
  "lastActiveAt", ARGV[6]
)
if ARGV[7] ~= "" then
  redis.call("HSET", KEYS[1], "originSid", ARGV[7])
end
redis.call("EXPIRE", KEYS[1], ARGV[8])
return 1
`;

export const claimStudioRuntimeAdmissionScript = `
local currentLifecycleId = redis.call("HGET", KEYS[1], "sandboxId")
if ARGV[1] ~= "" and (not currentLifecycleId or currentLifecycleId ~= ARGV[1]) then
  return -1
end
local generation = redis.call("HINCRBY", KEYS[1], "generation", 1)
redis.call("HSET", KEYS[1], "ownerKind", ARGV[2], "ownerId", ARGV[3], "lastActiveAt", ARGV[4])
redis.call("EXPIRE", KEYS[1], ARGV[5])
return generation
`;

export const expireIdleSessionIfCurrentScript = `
local currentLifecycleId = redis.call("HGET", KEYS[1], "sandboxId")
if not currentLifecycleId or currentLifecycleId ~= ARGV[1] then
  return 0
end
local ownerKind = redis.call("HGET", KEYS[1], "ownerKind") or "idle"
if ownerKind == "build" or ownerKind == "preview" then
  return 0
end
if redis.call("EXISTS", KEYS[2]) == 1 then
  return 0
end
local observedGeneration = ARGV[2]
if observedGeneration ~= "" then
  local currentGeneration = redis.call("HGET", KEYS[1], "generation") or "0"
  if currentGeneration ~= observedGeneration then
    return 0
  end
end
redis.call("HSET", KEYS[1], "state", "expired", "lastActiveAt", ARGV[3])
redis.call("EXPIRE", KEYS[1], ARGV[4])
return 1
`;

export const incrementTurnIfCurrentScript = `
local currentLifecycleId = redis.call("HGET", KEYS[1], "sandboxId")
if not currentLifecycleId or currentLifecycleId ~= ARGV[1] then
  return -1
end
local nextTurn = redis.call("HINCRBY", KEYS[1], "turnCount", 1)
redis.call("HSET", KEYS[1], "lastActiveAt", ARGV[2])
redis.call("EXPIRE", KEYS[1], ARGV[3])
return nextTurn
`;
