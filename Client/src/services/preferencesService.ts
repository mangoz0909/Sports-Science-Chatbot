import { supabase } from "../lib/supabaseClient";
import { getCurrentUser, requireCurrentUser } from "../lib/currentUser";
import { markOnboardingSkippedLocally } from "../lib/postLogin";

export type UserPreferences = {
  primary_sport: string;
  experience_level: string;
  main_goal: string;
  training_days: string;
  competition_level: string;
  injury_areas: string;
  priorities: string;
  sleep_range: string;
  athlete_type: string;
  age?: string;
  height_cm?: string;
  weight_kg?: string;
  activity_level?: string;
  workout_duration?: string;
  equipment_access?: string;
  dietary_preference?: string;
  food_allergies?: string;
  foods_avoid?: string;
  meals_per_day?: string;
  cooking_access?: string;
};

/**
 * Every profile column the two forms write, all present, all strings.
 *
 * `UserPreferences` marks the body and nutrition columns optional because not
 * every caller sets them — but the onboarding survey and the profile page both
 * do, so they share one shape. Keeping a single list is the point: the survey
 * collected eleven columns the profile page had no inputs for, which is how
 * allergies and body metrics ended up editable only by retaking the survey.
 */
export type ExtendedUserPreferences = Required<UserPreferences>;

export async function getUserPreferences() {
  const user = await getCurrentUser();

  if (!user) return null;

  const { data, error } = await supabase
    .from("profiles")
    .select(
      `
      primary_sport,
      experience_level,
      main_goal,
      training_days,
      competition_level,
      injury_areas,
      priorities,
      sleep_range,
      athlete_type,
      age,
      height_cm,
      weight_kg,
      activity_level,
      workout_duration,
      equipment_access,
      dietary_preference,
      food_allergies,
      foods_avoid,
      meals_per_day,
      cooking_access
    `
    )
    .eq("id", user.id)
    .maybeSingle();

  if (error) throw error;

  return data;
}

export async function saveUserPreferences(preferences: Partial<UserPreferences>) {
  const user = await requireCurrentUser(
    "You must be logged in to save your profile."
  );

  // Upsert rather than update: a user who signed up with email confirmation
  // never got a profiles row created, so `.update()` matched zero rows and
  // `.single()` failed the whole survey with an opaque PGRST116.
  const result = await supabase
    .from("profiles")
    .upsert(
      {
        ...preferences,
        onboarding_skipped: false,
        id: user.id,
        email: user.email,
      },
      { onConflict: "id" }
    )
    .select()
    .single();

  if (!result.error) return result.data;

  const missingColumn = result.error.code === "42703" ||
    result.error.code === "PGRST204" ||
    /column .*onboarding_skipped.* does not exist/i.test(result.error.message ?? "");

  if (!missingColumn) throw result.error;

  const fallback = await supabase
    .from("profiles")
    .upsert(
      {
        ...preferences,
        id: user.id,
        email: user.email,
      },
      { onConflict: "id" }
    )
    .select()
    .single();

  if (fallback.error) throw fallback.error;
  return fallback.data;
}

export async function skipOnboarding() {
  const user = await requireCurrentUser(
    "You must be logged in to skip onboarding."
  );

  const result = await supabase
    .from("profiles")
    .upsert(
      {
        id: user.id,
        email: user.email,
        onboarding_skipped: true,
      },
      { onConflict: "id" }
    )
    .select()
    .single();

  if (!result.error) {
    markOnboardingSkippedLocally(user.id);
    return result.data;
  }

  const missingColumn = result.error.code === "42703" ||
    result.error.code === "PGRST204" ||
    /column .*onboarding_skipped.* does not exist/i.test(result.error.message ?? "");

  if (!missingColumn) throw result.error;

  const fallback = await supabase
    .from("profiles")
    .upsert(
      {
        id: user.id,
        email: user.email,
      },
      { onConflict: "id" }
    )
    .select()
    .single();

  if (fallback.error) throw fallback.error;
  markOnboardingSkippedLocally(user.id);
  return fallback.data;
}