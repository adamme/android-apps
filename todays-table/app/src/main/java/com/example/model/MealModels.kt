package com.example.model

import java.security.MessageDigest
import java.util.Calendar
import java.util.Locale

enum class ServiceFilter {
    ALL,
    HELLO_FRESH,
    YELLOW_PICNIC
}

data class UnratedMeal(
    val tab: String,
    val rowNumber: Int,
    val meal: String,
    val recipeUrl: String? = null,
    val imageUrl: String? = null,
    val deliveryWeek: String? = null,
    val rater1Name: String? = null,
    val rater2Name: String? = null
) {
    val uniqueId: String
        get() = "${tab}_${rowNumber}_${meal.hashCode()}"

    val imageCacheKey: String
        get() {
            val raw = "${tab.lowercase().trim()}::${meal.lowercase().trim()}"
            val bytes = MessageDigest.getInstance("MD5").digest(raw.toByteArray())
            return bytes.joinToString("") { "%02x".format(it) }
        }

    val isHelloFresh: Boolean
        get() = tab.replace(" ", "").equals("HelloFresh", ignoreCase = true)

    val isYellowPicnic: Boolean
        get() = tab.replace(" ", "").equals("YellowPicnic", ignoreCase = true)

    /**
     * Chronological sort key (YYYYMMDD) for upcoming delivery weeks.
     * Meals without a future delivery week (already delivered or current-week YellowPicnic)
     * return 0 so they stay at the top ahead of future weeks.
     */
    val deliveryWeekSortKey: Int
        get() {
            val raw = deliveryWeek?.trim().orEmpty()
            if (raw.isEmpty()) return 0

            val isoMatch = Regex("""(\d{4})-(\d{1,2})-(\d{1,2})""").find(raw)
            if (isoMatch != null) {
                val y = isoMatch.groupValues[1].toIntOrNull() ?: return 0
                val m = isoMatch.groupValues[2].toIntOrNull() ?: return 0
                val d = isoMatch.groupValues[3].toIntOrNull() ?: return 0
                return y * 10000 + m * 100 + d
            }

            val monthMatch = Regex(
                """\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:,\s*(\d{4}))?\b""",
                RegexOption.IGNORE_CASE
            ).find(raw) ?: return 0

            val monthMap = mapOf(
                "jan" to 1, "feb" to 2, "mar" to 3, "apr" to 4,
                "may" to 5, "jun" to 6, "jul" to 7, "aug" to 8,
                "sep" to 9, "oct" to 10, "nov" to 11, "dec" to 12
            )
            val month = monthMap[monthMatch.groupValues[1].lowercase(Locale.US)] ?: return 0
            val day = monthMatch.groupValues[2].toIntOrNull() ?: return 0
            val explicitYear = monthMatch.groupValues[3].toIntOrNull()
            val year = if (explicitYear != null) {
                explicitYear
            } else {
                val cal = Calendar.getInstance()
                val nowYear = cal.get(Calendar.YEAR)
                val nowMonth = cal.get(Calendar.MONTH) + 1
                when {
                    month - nowMonth < -6 -> nowYear + 1
                    month - nowMonth > 6 -> nowYear - 1
                    else -> nowYear
                }
            }
            return year * 10000 + month * 100 + day
        }

    /**
     * Returns true when this meal's delivery date is strictly after [todayKey] (YYYYMMDD),
     * meaning the box/week has not been delivered yet.
     */
    fun isFutureDelivery(todayKey: Int = currentDateKey()): Boolean {
        val sortKey = deliveryWeekSortKey
        return sortKey != 0 && sortKey > todayKey
    }

    /**
     * Cleans up accidental duplicated trailing phrases in sheet titles for display,
     * while preserving [meal] untouched for POST submission.
     */
    val displayMealName: String
        get() {
            val trimmed = meal.trim()
            val withIndex = trimmed.indexOf("with ", ignoreCase = true)
            if (withIndex > 0) {
                val suffix = trimmed.substring(withIndex)
                val halfLen = suffix.length / 2
                if (halfLen >= 8) {
                    val firstHalf = suffix.substring(0, halfLen).trim()
                    val secondHalf = suffix.substring(halfLen).trim()
                    if (firstHalf.equals(secondHalf, ignoreCase = true)) {
                        return trimmed.substring(0, withIndex) + firstHalf
                    }
                }
            }
            return trimmed
        }

    companion object {
        fun currentDateKey(calendar: Calendar = Calendar.getInstance()): Int {
            return calendar.get(Calendar.YEAR) * 10000 +
                (calendar.get(Calendar.MONTH) + 1) * 100 +
                calendar.get(Calendar.DAY_OF_MONTH)
        }
    }
}

data class RaterNames(
    val rater1: String,
    val rater2: String
) {
    companion object {
        fun formatRatingLabel(raterName: String): String {
            val trimmed = raterName.trim()
            if (trimmed.isEmpty()) return "Rating"
            if (trimmed.contains("rating", ignoreCase = true)) return trimmed
            return if (trimmed.endsWith("'s", ignoreCase = true) || trimmed.endsWith("\u2019s", ignoreCase = true)) {
                "$trimmed Rating"
            } else {
                "$trimmed\u2019s Rating"
            }
        }
    }
}

data class RateMealRequest(
    val tab: String,
    val rowNumber: Int,
    val meal: String,
    val date: String,
    val rater1: String,
    val rater2: String,
    val rater1Name: String = "",
    val rater2Name: String = "",
    val notes: String = ""
)

data class StatusBanner(
    val id: Long,
    val message: String,
    val isError: Boolean = false
)

sealed interface MealImageState {
    data object GenericPlated : MealImageState
    data object SearchingOnline : MealImageState
    data class OnlineImage(val url: String) : MealImageState
}

sealed interface MealsUiState {
    data object Loading : MealsUiState
    data class Success(val meals: List<UnratedMeal>) : MealsUiState
    data class Error(val message: String) : MealsUiState
}

data class HistoryMealEntry(
    val id: String,
    val tab: String,
    val meal: String,
    val date: String,
    val dateSortKey: Int,
    val rater1: String,
    val rater2: String,
    val average: String,
    val notes: String = "",
    val count: Int = 1,
    val allDates: List<String> = emptyList(),
    val recipeUrl: String? = null,
    val imageUrl: String? = null,
    val rater1Name: String? = null,
    val rater2Name: String? = null
) {
    val isHelloFresh: Boolean
        get() = tab.replace(" ", "").equals("HelloFresh", ignoreCase = true)

    val isYellowPicnic: Boolean
        get() = tab.replace(" ", "").equals("YellowPicnic", ignoreCase = true)

    val year: Int
        get() = if (dateSortKey > 0) dateSortKey / 10000 else 0

    val month: Int
        get() = if (dateSortKey > 0) (dateSortKey / 100) % 100 else 0

    val day: Int
        get() = if (dateSortKey > 0) dateSortKey % 100 else 0

    val monthYearLabel: String
        get() {
            if (year <= 0 || month !in 1..12) return "Undated"
            return "${FULL_MONTHS[month - 1]} $year"
        }

    val shortMonthYearLabel: String
        get() {
            if (year <= 0 || month !in 1..12) return "Undated"
            return "${SHORT_MONTHS[month - 1]} $year"
        }

    val displayDate: String
        get() {
            if (year <= 0 || month !in 1..12 || day !in 1..31) return date.ifBlank { "Undated" }
            return "${SHORT_MONTHS[month - 1]} $day, $year"
        }

    val hasRatings: Boolean
        get() = rater1.isNotBlank() || rater2.isNotBlank() || average.isNotBlank()

    val displayMealName: String
        get() {
            val trimmed = meal.trim()
            val withIndex = trimmed.indexOf("with ", ignoreCase = true)
            if (withIndex > 0) {
                val suffix = trimmed.substring(withIndex)
                val halfLen = suffix.length / 2
                if (halfLen >= 8) {
                    val firstHalf = suffix.substring(0, halfLen).trim()
                    val secondHalf = suffix.substring(halfLen).trim()
                    if (firstHalf.equals(secondHalf, ignoreCase = true)) {
                        return trimmed.substring(0, withIndex) + firstHalf
                    }
                }
            }
            return trimmed
        }

    companion object {
        private val FULL_MONTHS = arrayOf(
            "January", "February", "March", "April", "May", "June",
            "July", "August", "September", "October", "November", "December"
        )
        private val SHORT_MONTHS = arrayOf(
            "Jan", "Feb", "Mar", "Apr", "May", "Jun",
            "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
        )

        fun formatDisplayDate(rawDate: String): String {
            val trimmed = rawDate.trim()
            if (trimmed.isEmpty()) return ""
            val usMatch = Regex("""^(\d{1,2})/(\d{1,2})/(\d{2,4})$""").find(trimmed)
            if (usMatch != null) {
                val m = usMatch.groupValues[1].toIntOrNull() ?: return trimmed
                val d = usMatch.groupValues[2].toIntOrNull() ?: return trimmed
                var y = usMatch.groupValues[3].toIntOrNull() ?: return trimmed
                if (y < 100) y += 2000
                if (m in 1..12 && d in 1..31) {
                    return "${SHORT_MONTHS[m - 1]} $d, $y"
                }
            }
            val isoMatch = Regex("""^(\d{4})-(\d{1,2})-(\d{1,2})""").find(trimmed)
            if (isoMatch != null) {
                val y = isoMatch.groupValues[1].toIntOrNull() ?: return trimmed
                val m = isoMatch.groupValues[2].toIntOrNull() ?: return trimmed
                val d = isoMatch.groupValues[3].toIntOrNull() ?: return trimmed
                if (m in 1..12 && d in 1..31) {
                    return "${SHORT_MONTHS[m - 1]} $d, $y"
                }
            }
            return trimmed
        }
    }
}

data class HistoryCatalog(
    val entries: List<HistoryMealEntry>,
    val totalMeals: Int,
    val uniqueRecipes: Int
)

sealed interface HistoryUiState {
    data object Loading : HistoryUiState
    data class Success(val catalog: HistoryCatalog) : HistoryUiState
    data class Error(val message: String) : HistoryUiState
}
