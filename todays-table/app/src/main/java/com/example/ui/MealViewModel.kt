package com.example.ui

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.example.data.MealRepository
import com.example.model.HistoryUiState
import com.example.model.MealImageState
import com.example.model.MealsUiState
import com.example.model.RateMealRequest
import com.example.model.RaterNames
import com.example.model.ServiceFilter
import com.example.model.StatusBanner
import com.example.model.UnratedMeal
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private const val TAG = "MealViewModel"

class MealViewModel(
    private val repository: MealRepository
) : ViewModel() {

    private val _webAppUrl = MutableStateFlow(repository.getSavedWebAppUrl())
    val webAppUrl: StateFlow<String> = _webAppUrl.asStateFlow()

    private val _googleSheetUrl = MutableStateFlow(repository.getSavedGoogleSheetUrl())
    val googleSheetUrl: StateFlow<String> = _googleSheetUrl.asStateFlow()

    private val _appsScriptOmitsColumnE = MutableStateFlow(false)
    val appsScriptOmitsColumnE: StateFlow<Boolean> = _appsScriptOmitsColumnE.asStateFlow()

    private val _mealsUiState = MutableStateFlow<MealsUiState>(MealsUiState.Loading)
    val mealsUiState: StateFlow<MealsUiState> = _mealsUiState.asStateFlow()

    private val _serviceFilter = MutableStateFlow(ServiceFilter.ALL)
    val serviceFilter: StateFlow<ServiceFilter> = _serviceFilter.asStateFlow()

    private val _imageStates = MutableStateFlow<Map<String, MealImageState>>(emptyMap())
    val imageStates: StateFlow<Map<String, MealImageState>> = _imageStates.asStateFlow()

    private val _selectedMeal = MutableStateFlow<UnratedMeal?>(null)
    val selectedMeal: StateFlow<UnratedMeal?> = _selectedMeal.asStateFlow()

    private val _raterNames = MutableStateFlow(repository.getCachedRaterNames())
    val raterNames: StateFlow<RaterNames> = _raterNames.asStateFlow()

    private val _submitError = MutableStateFlow<String?>(null)
    val submitError: StateFlow<String?> = _submitError.asStateFlow()

    private val _statusBanner = MutableStateFlow<StatusBanner?>(null)
    val statusBanner: StateFlow<StatusBanner?> = _statusBanner.asStateFlow()
    private val bannerIdCounter = AtomicLong(0L)
    private var statusBannerDismissJob: Job? = null
    private var postSubmitSyncJob: Job? = null

    private val _isRefreshing = MutableStateFlow(false)
    val isRefreshing: StateFlow<Boolean> = _isRefreshing.asStateFlow()

    private val _historyUiState = MutableStateFlow<HistoryUiState>(HistoryUiState.Loading)
    val historyUiState: StateFlow<HistoryUiState> = _historyUiState.asStateFlow()

    private val _isRefreshingHistory = MutableStateFlow(false)
    val isRefreshingHistory: StateFlow<Boolean> = _isRefreshingHistory.asStateFlow()

    private var hasFetchedHistoryThisSession = false
    private var historyFetchJob: Job? = null

    init {
        repository.getCachedHistoryCatalog()?.let { cachedHistory ->
            _historyUiState.value = HistoryUiState.Success(cachedHistory)
        }
        val cachedMeals = repository.getCachedUnratedMeals()?.let { sortMealsByUpcomingWeek(it) }
        if (!cachedMeals.isNullOrEmpty()) {
            val initialImages = mutableMapOf<String, MealImageState>()
            cachedMeals.forEach { meal ->
                repository.getImmediateCachedImageState(meal)?.let { cachedImg ->
                    initialImages[meal.imageCacheKey] = cachedImg
                }
            }
            _imageStates.value = initialImages
            _mealsUiState.value = MealsUiState.Success(cachedMeals)
            cachedMeals.forEach { meal ->
                if (!initialImages.containsKey(meal.imageCacheKey)) {
                    resolveMealImage(meal)
                }
            }
            loadUnratedMeals(showLoadingSpinner = false)
        } else {
            loadUnratedMeals(showLoadingSpinner = true)
        }
    }

    /**
     * Called only while the app is open and visible in the foreground.
     */
    suspend fun syncSheetWhileForeground() {
        if (repository.hasPendingSubmissions()) return
        try {
            val startGen = repository.currentMutationGeneration()
            val latestMeals = repository.fetchUnratedMeals(_webAppUrl.value)
            if (repository.currentMutationGeneration() != startGen) return
            _appsScriptOmitsColumnE.value = !repository.lastAppsScriptIncludedColumnE
            applyMealsUpdate(latestMeals)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.d(TAG, "Foreground sheet sync skipped: ${e.localizedMessage}")
        }
    }

    private fun sortMealsByUpcomingWeek(meals: List<UnratedMeal>): List<UnratedMeal> {
        return meals
            .withIndex()
            .sortedWith(
                compareBy<IndexedValue<UnratedMeal>> { it.value.deliveryWeekSortKey }
                    .thenBy { it.index }
            )
            .map { it.value }
    }

    private fun applyMealsUpdate(meals: List<UnratedMeal>) {
        _raterNames.value = repository.getCachedRaterNames()
        val sortedMeals = sortMealsByUpcomingWeek(repository.excludePendingMeals(meals))
        val activeKeys = sortedMeals.map { it.imageCacheKey }.toSet()
        _imageStates.update { current ->
            current.filterKeys { it in activeKeys }
        }
        sortedMeals.forEach { meal ->
            val key = meal.imageCacheKey
            val currentImg = _imageStates.value[key]
            val immediate = repository.getImmediateCachedImageState(meal)
            if (immediate != null &&
                (currentImg == null ||
                    (immediate is MealImageState.OnlineImage && currentImg !is MealImageState.OnlineImage))
            ) {
                updateImageState(key, immediate)
            }
        }
        val currentState = _mealsUiState.value
        if (currentState !is MealsUiState.Success || currentState.meals != sortedMeals) {
            _mealsUiState.value = MealsUiState.Success(sortedMeals)
        }
        sortedMeals.forEach { meal ->
            val existing = _imageStates.value[meal.imageCacheKey]
            if (existing == null) {
                resolveMealImage(meal)
            }
        }
    }

    fun setServiceFilter(filter: ServiceFilter) {
        _serviceFilter.value = filter
    }

    fun selectMealForRating(meal: UnratedMeal?) {
        _submitError.value = null
        _selectedMeal.value = meal
        if (meal != null) {
            val currentImgState = _imageStates.value[meal.imageCacheKey]
            if (currentImgState == null) {
                resolveMealImage(meal)
            }
        }
    }

    fun dismissStatusBanner() {
        statusBannerDismissJob?.cancel()
        statusBannerDismissJob = null
        _statusBanner.value = null
    }

    private fun showTemporaryStatusBanner(message: String, durationMs: Long = 1_000L) {
        statusBannerDismissJob?.cancel()
        val banner = StatusBanner(
            id = bannerIdCounter.incrementAndGet(),
            message = message,
            isError = false
        )
        _statusBanner.value = banner
        statusBannerDismissJob = viewModelScope.launch {
            delay(durationMs)
            if (_statusBanner.value?.id == banner.id) {
                _statusBanner.value = null
            }
        }
    }

    private fun showErrorStatusBanner(message: String) {
        statusBannerDismissJob?.cancel()
        statusBannerDismissJob = null
        _statusBanner.value = StatusBanner(
            id = bannerIdCounter.incrementAndGet(),
            message = message,
            isError = true
        )
    }

    fun updateUrls(
        newWebAppUrl: String,
        newGoogleSheetUrl: String
    ) {
        val cleanedWebApp = newWebAppUrl.trim().ifBlank { MealRepository.DEFAULT_WEB_APP_URL }
        val cleanedSheet = newGoogleSheetUrl.trim()
        repository.saveGoogleSheetUrl(cleanedSheet)
        repository.saveWebAppUrl(cleanedWebApp)
        _webAppUrl.value = repository.getSavedWebAppUrl()
        _googleSheetUrl.value = repository.getSavedGoogleSheetUrl()
        _imageStates.update { current ->
            current.filterValues { it is MealImageState.OnlineImage }
        }
        hasFetchedHistoryThisSession = false
        _historyUiState.value = HistoryUiState.Loading
        loadUnratedMeals(showLoadingSpinner = true)
    }

    fun resetWebAppUrl() {
        repository.clearLocallyCompletedMeals()
        updateUrls(MealRepository.DEFAULT_WEB_APP_URL, _googleSheetUrl.value)
    }

    fun refreshFromSheet() {
        viewModelScope.launch {
            _isRefreshing.value = true
            try {
                repository.clearLocallyCompletedMeals()
                val startGen = repository.currentMutationGeneration()
                val meals = repository.fetchUnratedMeals(_webAppUrl.value)
                if (repository.currentMutationGeneration() == startGen) {
                    _appsScriptOmitsColumnE.value = !repository.lastAppsScriptIncludedColumnE
                    applyMealsUpdate(meals)
                } else if (!repository.hasPendingSubmissions()) {
                    val freshGen = repository.currentMutationGeneration()
                    val freshMeals = repository.fetchUnratedMeals(_webAppUrl.value)
                    if (repository.currentMutationGeneration() == freshGen) {
                        _appsScriptOmitsColumnE.value = !repository.lastAppsScriptIncludedColumnE
                        applyMealsUpdate(freshMeals)
                    }
                }
                if (!hasFetchedHistoryThisSession) {
                    loadHistory(forceRefresh = false, showPullIndicator = false)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Failed to refresh unrated meals from Google Sheet", e)
                if (_mealsUiState.value !is MealsUiState.Success) {
                    _mealsUiState.value = MealsUiState.Error(
                        e.localizedMessage ?: "Unable to load unrated meals from Google Sheet."
                    )
                }
            } finally {
                _isRefreshing.value = false
            }
        }
    }

    fun loadUnratedMeals(showLoadingSpinner: Boolean = true) {
        viewModelScope.launch {
            if (showLoadingSpinner || _mealsUiState.value !is MealsUiState.Success) {
                _mealsUiState.value = MealsUiState.Loading
            }
            try {
                repository.clearLocallyCompletedMeals()
                val startGen = repository.currentMutationGeneration()
                val meals = repository.fetchUnratedMeals(_webAppUrl.value)
                if (repository.currentMutationGeneration() == startGen) {
                    _appsScriptOmitsColumnE.value = !repository.lastAppsScriptIncludedColumnE
                    applyMealsUpdate(meals)
                } else if (!repository.hasPendingSubmissions()) {
                    val freshGen = repository.currentMutationGeneration()
                    val freshMeals = repository.fetchUnratedMeals(_webAppUrl.value)
                    if (repository.currentMutationGeneration() == freshGen) {
                        _appsScriptOmitsColumnE.value = !repository.lastAppsScriptIncludedColumnE
                        applyMealsUpdate(freshMeals)
                    }
                }
                if (!hasFetchedHistoryThisSession) {
                    loadHistory(forceRefresh = false, showPullIndicator = false)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Failed to fetch unrated meals from Google Sheet", e)
                if (_mealsUiState.value !is MealsUiState.Success) {
                    _mealsUiState.value = MealsUiState.Error(
                        e.localizedMessage ?: "Unable to load unrated meals from Google Sheet."
                    )
                }
            }
        }
    }

    fun ensureHistoryLoaded() {
        if (!hasFetchedHistoryThisSession || _historyUiState.value is HistoryUiState.Error) {
            loadHistory(forceRefresh = false, showPullIndicator = false)
        }
    }

    fun refreshHistory() {
        loadHistory(forceRefresh = true, showPullIndicator = true)
    }

    private fun loadHistory(
        forceRefresh: Boolean,
        showPullIndicator: Boolean
    ) {
        if (historyFetchJob?.isActive == true && !forceRefresh) return
        historyFetchJob?.cancel()
        historyFetchJob = viewModelScope.launch {
            if (showPullIndicator) {
                _isRefreshingHistory.value = true
            } else if (_historyUiState.value !is HistoryUiState.Success) {
                _historyUiState.value = HistoryUiState.Loading
            }
            try {
                val catalog = repository.fetchMealHistory(
                    webAppUrl = _webAppUrl.value,
                    forceRefresh = forceRefresh
                )
                hasFetchedHistoryThisSession = true
                _raterNames.value = repository.getCachedRaterNames()
                _historyUiState.value = HistoryUiState.Success(catalog)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Failed to fetch meal history from Google Sheet", e)
                if (_historyUiState.value !is HistoryUiState.Success) {
                    _historyUiState.value = HistoryUiState.Error(
                        e.localizedMessage ?: "Unable to load meal history from Google Sheet."
                    )
                }
            } finally {
                if (showPullIndicator) {
                    _isRefreshingHistory.value = false
                }
            }
        }
    }

    fun resolveMealImage(meal: UnratedMeal) {
        viewModelScope.launch {
            val key = meal.imageCacheKey
            try {
                val immediate = repository.getImmediateCachedImageState(meal)
                if (immediate != null) {
                    updateImageState(key, immediate)
                    return@launch
                }

                if (meal.isYellowPicnic) {
                    updateImageState(key, MealImageState.GenericPlated)
                } else {
                    updateImageState(key, MealImageState.SearchingOnline)
                    val resolved = repository.resolveHelloFreshImage(meal)
                    updateImageState(key, resolved)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Image resolution failed for ${meal.meal}", e)
                updateImageState(key, MealImageState.GenericPlated)
            }
        }
    }

    private fun updateImageState(key: String, state: MealImageState) {
        _imageStates.update { current ->
            current + (key to state)
        }
    }

    fun submitMealRating(
        meal: UnratedMeal,
        dateString: String,
        rater1Choice: String,
        rater2Choice: String,
        notes: String = ""
    ) {
        val trimmedDate = dateString.trim()
        if (trimmedDate.isBlank()) {
            _submitError.value = "Please select a valid date."
            return
        }
        val effectiveRater1Name = meal.rater1Name?.takeIf { it.isNotBlank() } ?: _raterNames.value.rater1
        val effectiveRater2Name = meal.rater2Name?.takeIf { it.isNotBlank() } ?: _raterNames.value.rater2

        if (rater1Choice.isBlank() || rater2Choice.isBlank()) {
            _submitError.value = "Please select a rating (1–10 or '-') for both $effectiveRater1Name and $effectiveRater2Name."
            return
        }
        if (repository.isMealPending(meal)) {
            _selectedMeal.value = null
            return
        }

        val request = RateMealRequest(
            tab = meal.tab,
            rowNumber = meal.rowNumber,
            meal = meal.meal,
            date = trimmedDate,
            rater1 = rater1Choice,
            rater2 = rater2Choice,
            rater1Name = effectiveRater1Name,
            rater2Name = effectiveRater2Name,
            notes = notes.trim()
        )

        // Hide popup immediately and optimistically remove meal from the visible queue
        _submitError.value = null
        _selectedMeal.value = null
        postSubmitSyncJob?.cancel()

        val submissionDeferred = repository.enqueueRatingSubmission(
            webAppUrl = _webAppUrl.value,
            meal = meal,
            ratingRequest = request
        )

        val currentState = _mealsUiState.value
        if (currentState is MealsUiState.Success) {
            val remaining = currentState.meals.filterNot {
                it.tab == meal.tab && it.rowNumber == meal.rowNumber && it.meal == meal.meal
            }
            _mealsUiState.value = MealsUiState.Success(remaining)
            repository.saveCachedUnratedMeals(remaining)
        }

        viewModelScope.launch {
            val result = submissionDeferred.await()
            result.fold(
                onSuccess = {
                    val remainingMeals = (_mealsUiState.value as? MealsUiState.Success)?.meals.orEmpty()
                    if (remainingMeals.none { it.imageCacheKey == meal.imageCacheKey }) {
                        _imageStates.update { current -> current - meal.imageCacheKey }
                    }
                    showTemporaryStatusBanner("Saved “${meal.displayMealName}” (${meal.tab})", 1_000L)

                    if (!repository.hasPendingSubmissions()) {
                        postSubmitSyncJob?.cancel()
                        postSubmitSyncJob = viewModelScope.launch {
                            // Refresh immediately and after row movement settles
                            syncSheetWhileForeground()
                            loadHistory(forceRefresh = true, showPullIndicator = false)
                            delay(1_800L)
                            syncSheetWhileForeground()
                        }
                    }
                },
                onFailure = { error ->
                    Log.e(TAG, "Failed to submit meal rating", error)
                    restoreMealAfterFailedSubmission(meal)
                    val detail = error.localizedMessage ?: "Failed to save rating to Google Sheet."
                    showErrorStatusBanner("Couldn’t save “${meal.displayMealName}”: $detail")
                }
            )
        }
    }

    private fun restoreMealAfterFailedSubmission(meal: UnratedMeal) {
        val currentState = _mealsUiState.value
        if (currentState is MealsUiState.Success) {
            val alreadyPresent = currentState.meals.any {
                it.tab == meal.tab && it.rowNumber == meal.rowNumber && it.meal == meal.meal
            }
            if (!alreadyPresent) {
                val restored = sortMealsByUpcomingWeek(currentState.meals + meal)
                _mealsUiState.value = MealsUiState.Success(restored)
                repository.saveCachedUnratedMeals(restored)
            }
        }
        if (_imageStates.value[meal.imageCacheKey] == null) {
            resolveMealImage(meal)
        }
    }

    companion object {
        fun formatRelativeDate(daysOffset: Int): String {
            val cal = Calendar.getInstance()
            cal.add(Calendar.DAY_OF_YEAR, daysOffset)
            val sdf = SimpleDateFormat("MM/dd/yyyy", Locale.US)
            return sdf.format(cal.time)
        }

        fun formatUtcMillisToDate(utcMillis: Long): String {
            val sdf = SimpleDateFormat("MM/dd/yyyy", Locale.US).apply {
                timeZone = TimeZone.getTimeZone("UTC")
            }
            return sdf.format(utcMillis)
        }

        fun provideFactory(repository: MealRepository): ViewModelProvider.Factory =
            viewModelFactory {
                initializer {
                    MealViewModel(repository)
                }
            }
    }
}
