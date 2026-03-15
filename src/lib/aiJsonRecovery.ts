/**
 * aiJsonRecovery.ts
 * 
 * Utility to extract and repair JSON blocks from LLM outputs.
 * Handles markdown code fences, trailing commas, and truncated arrays.
 */

export const repairJson = (text: string): string => {
  let cleaned = text.trim();

  // 1. Extract from markdown code fences if present
  const jsonMatch = cleaned.match(/```json\s*([\s\S]*?)\s*```/) || 
                    cleaned.match(/```\s*([\s\S]*?)\s*```/);
  
  if (jsonMatch) {
    cleaned = jsonMatch[1].trim();
  }

  // 2. Remove comments (common in some LLM outputs)
  cleaned = cleaned.replace(/\/\/.*$/gm, '');

  // 3. Basic repair: Trailing commas in arrays or objects
  // Matches a comma followed by closing bracket or brace, possibly with whitespace
  cleaned = cleaned.replace(/,\s*([\]}])/g, '$1');

  return cleaned;
};

export const parseAiJson = <T>(text: string): T => {
  const repaired = repairJson(text);
  
  try {
    return JSON.parse(repaired) as T;
  } catch (e) {
    console.warn('[AIJsonRecovery] standard parse failed, attempting deep recovery...', e);
    
    // Attempt deep recovery for truncated JSON (common with max_tokens limits)
    try {
      return attemptDeepRecovery<T>(repaired);
    } catch (deepError) {
      console.error('[AIJsonRecovery] recovery failed completely');
      throw new Error(`Failed to parse AI response as JSON: ${repaired.slice(0, 100)}...`);
    }
  }
};

/**
 * Attempts to close unclosed JSON structures (arrays/objects)
 */
function attemptDeepRecovery<T>(json: string): T {
  let balanced = json;
  const stack: string[] = [];
  
  for (let i = 0; i < balanced.length; i++) {
    const char = balanced[i];
    if (char === '{') stack.push('}');
    else if (char === '[') stack.push(']');
    else if (char === '}' || char === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === char) {
        stack.pop();
      }
    }
  }

  // Close the stack in reverse
  while (stack.length > 0) {
    balanced += stack.pop();
  }

  return JSON.parse(balanced) as T;
}
