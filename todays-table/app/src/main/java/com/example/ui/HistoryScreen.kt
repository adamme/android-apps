package com.example.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DinnerDining
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.LocalDining
import androidx.compose.material.icons.filled.RamenDining
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.RiceBowl
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SoupKitchen
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import coil.compose.SubcomposeAsyncImage
import coil.request.ImageRequest
import com.example.R
import com.example.model.HistoryMealEntry
import com.example.model.HistoryUiState
import com.example.model.RaterNames
import com.example.model.ServiceFilter
import com.example.ui.components.ServiceBadge
import com.example.ui.theme.HelloFreshBorderDark
import com.example.ui.theme.HelloFreshBorderLight
import com.example.ui.theme.HelloFreshCardSurfaceDark
import com.example.ui.theme.HelloFreshCardSurfaceLight
import com.example.ui.theme.HelloFreshTextDark
import com.example.ui.theme.HelloFreshTextLight
import com.example.ui.theme.YellowPicnicBorderDark
import com.example.ui.theme.YellowPicnicBorderLight
import com.example.ui.theme.YellowPicnicCardSurfaceDark
import com.example.ui.theme.YellowPicnicCardSurfaceLight
import com.example.ui.theme.YellowPicnicTextDark
import com.example.ui.theme.YellowPicnicTextLight
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private sealed interface HistoryListItem {
    val key: String
    val scrubLabel: String
    val year: Int

    data class MonthHeader(
        val label: String,
        override val scrubLabel: String,
        override val year: Int,
        val mealCount: Int
    ) : HistoryListItem {
        override val key: String = "month_hdr_$label"
    }

    data class MealRow(
        val entry: HistoryMealEntry
    ) : HistoryListItem {
        override val key: String = entry.id
        override val scrubLabel: String = entry.shortMonthYearLabel
        override val year: Int = entry.year
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HistoryScreen(
    uiState: HistoryUiState,
    isRefreshing: Boolean,
    raterNames: RaterNames,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onOpenRecipe: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    BackHandler(onBack = onBack)

    var searchQuery by rememberSaveable { mutableStateOf("") }
    var serviceFilter by rememberSaveable { mutableStateOf(ServiceFilter.ALL) }
    var selectedEntry by remember { mutableStateOf<HistoryMealEntry?>(null) }

    val listState = rememberLazyListState()
    val coroutineScope = rememberCoroutineScope()

    val filteredEntries by remember(uiState, searchQuery, serviceFilter) {
        derivedStateOf {
            val all = (uiState as? HistoryUiState.Success)?.catalog?.entries.orEmpty()
            val query = searchQuery.trim().lowercase()
            all.filter { entry ->
                val matchesService = when (serviceFilter) {
                    ServiceFilter.ALL -> true
                    ServiceFilter.HELLO_FRESH -> entry.isHelloFresh
                    ServiceFilter.YELLOW_PICNIC -> entry.isYellowPicnic
                }
                if (!matchesService) return@filter false
                if (query.isEmpty()) return@filter true
                entry.displayMealName.lowercase().contains(query) ||
                    entry.notes.lowercase().contains(query) ||
                    entry.displayDate.lowercase().contains(query) ||
                    entry.monthYearLabel.lowercase().contains(query) ||
                    entry.date.lowercase().contains(query)
            }
        }
    }

    val listItems by remember(filteredEntries) {
        derivedStateOf {
            buildGroupedHistoryItems(filteredEntries)
        }
    }

    val yearJumpTargets by remember(listItems) {
        derivedStateOf {
            val map = LinkedHashMap<Int, Int>()
            listItems.forEachIndexed { index, item ->
                if (item.year > 0 && !map.containsKey(item.year)) {
                    map[item.year] = index
                }
            }
            map
        }
    }

    val activeVisibleYear by remember(listItems) {
        derivedStateOf {
            listItems.getOrNull(listState.firstVisibleItemIndex)?.year ?: 0
        }
    }

    selectedEntry?.let { entry ->
        HistoryMealDetailSheet(
            entry = entry,
            defaultRaterNames = raterNames,
            onDismiss = { selectedEntry = null },
            onOpenRecipe = onOpenRecipe
        )
    }

    Scaffold(
        modifier = modifier.fillMaxSize(),
        contentWindowInsets = WindowInsets.safeDrawing,
        containerColor = MaterialTheme.colorScheme.background
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
        ) {
            HistoryHeader(
                uiState = uiState,
                filteredCount = filteredEntries.size,
                searchQuery = searchQuery,
                onSearchChange = { searchQuery = it },
                serviceFilter = serviceFilter,
                onFilterChange = { serviceFilter = it },
                yearJumpTargets = yearJumpTargets,
                activeYear = activeVisibleYear,
                onJumpToYear = { targetIndex ->
                    coroutineScope.launch {
                        listState.animateScrollToItem(targetIndex)
                    }
                },
                onBack = onBack,
                onRefresh = onRefresh
            )

            PullToRefreshBox(
                isRefreshing = isRefreshing,
                onRefresh = onRefresh,
                modifier = Modifier
                    .fillMaxSize()
                    .weight(1f)
            ) {
                when (uiState) {
                    is HistoryUiState.Loading -> {
                        Box(
                            modifier = Modifier.fillMaxSize(),
                            contentAlignment = Alignment.Center
                        ) {
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
                                Text(
                                    text = stringResource(R.string.history_loading),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                    }

                    is HistoryUiState.Error -> {
                        HistoryErrorView(
                            message = uiState.message,
                            onRetry = onRefresh
                        )
                    }

                    is HistoryUiState.Success -> {
                        if (listItems.isEmpty()) {
                            HistoryEmptyView(
                                hasSearchOrFilter = searchQuery.isNotBlank() || serviceFilter != ServiceFilter.ALL,
                                onClear = {
                                    searchQuery = ""
                                    serviceFilter = ServiceFilter.ALL
                                }
                            )
                        } else {
                            Box(modifier = Modifier.fillMaxSize()) {
                                val showScrubber = listItems.size >= 8
                                LazyColumn(
                                    state = listState,
                                    contentPadding = PaddingValues(
                                        start = 16.dp,
                                        end = if (showScrubber) 28.dp else 16.dp,
                                        top = 6.dp,
                                        bottom = 28.dp
                                    ),
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .testTag("history_meals_list")
                                ) {
                                    items(
                                        items = listItems,
                                        key = { it.key }
                                    ) { item ->
                                        when (item) {
                                            is HistoryListItem.MonthHeader -> {
                                                HistoryMonthHeader(
                                                    label = item.label,
                                                    mealCount = item.mealCount,
                                                    modifier = Modifier.widthIn(max = 640.dp)
                                                )
                                            }

                                            is HistoryListItem.MealRow -> {
                                                CompactHistoryMealCard(
                                                    entry = item.entry,
                                                    defaultRaterNames = raterNames,
                                                    onClick = { selectedEntry = item.entry },
                                                    modifier = Modifier.widthIn(max = 640.dp)
                                                )
                                            }
                                        }
                                    }
                                }

                                if (showScrubber) {
                                    DateFastScrollbar(
                                        listState = listState,
                                        items = listItems,
                                        modifier = Modifier
                                            .align(Alignment.CenterEnd)
                                            .fillMaxHeight()
                                            .padding(top = 8.dp, bottom = 16.dp, end = 4.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun buildGroupedHistoryItems(entries: List<HistoryMealEntry>): List<HistoryListItem> {
    if (entries.isEmpty()) return emptyList()
    val grouped = LinkedHashMap<String, MutableList<HistoryMealEntry>>()
    for (entry in entries) {
        val label = entry.monthYearLabel
        grouped.getOrPut(label) { mutableListOf() }.add(entry)
    }
    val items = mutableListOf<HistoryListItem>()
    for ((monthLabel, monthEntries) in grouped) {
        val first = monthEntries.first()
        items.add(
            HistoryListItem.MonthHeader(
                label = monthLabel,
                scrubLabel = first.shortMonthYearLabel,
                year = first.year,
                mealCount = monthEntries.size
            )
        )
        for (entry in monthEntries) {
            items.add(HistoryListItem.MealRow(entry))
        }
    }
    return items
}

@Composable
private fun HistoryHeader(
    uiState: HistoryUiState,
    filteredCount: Int,
    searchQuery: String,
    onSearchChange: (String) -> Unit,
    serviceFilter: ServiceFilter,
    onFilterChange: (ServiceFilter) -> Unit,
    yearJumpTargets: Map<Int, Int>,
    activeYear: Int,
    onJumpToYear: (Int) -> Unit,
    onBack: () -> Unit,
    onRefresh: () -> Unit
) {
    val catalog = (uiState as? HistoryUiState.Success)?.catalog
    val subtitleText = when {
        catalog == null -> stringResource(R.string.history_subtitle_default)
        searchQuery.isNotBlank() || serviceFilter != ServiceFilter.ALL ->
            "$filteredCount matching · ${catalog.uniqueRecipes} unique recipes"
        else ->
            "${catalog.totalMeals} delivered · ${catalog.uniqueRecipes} unique recipes"
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                Brush.verticalGradient(
                    colors = listOf(
                        MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.24f),
                        MaterialTheme.colorScheme.background
                    )
                )
            )
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Row(
                modifier = Modifier.weight(1f),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier.testTag("history_back_button")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = stringResource(R.string.action_back),
                        tint = MaterialTheme.colorScheme.onBackground
                    )
                }
                Column {
                    Text(
                        text = stringResource(R.string.history_title),
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onBackground
                    )
                    Text(
                        text = subtitleText,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }

            IconButton(
                onClick = onRefresh,
                modifier = Modifier.testTag("history_refresh_button")
            ) {
                Icon(
                    imageVector = Icons.Default.Refresh,
                    contentDescription = stringResource(R.string.action_refresh),
                    tint = MaterialTheme.colorScheme.onBackground
                )
            }
        }

        OutlinedTextField(
            value = searchQuery,
            onValueChange = onSearchChange,
            placeholder = {
                Text(
                    text = stringResource(R.string.history_search_placeholder),
                    style = MaterialTheme.typography.bodyMedium
                )
            },
            leadingIcon = {
                Icon(
                    imageVector = Icons.Default.Search,
                    contentDescription = null,
                    modifier = Modifier.size(20.dp)
                )
            },
            trailingIcon = {
                if (searchQuery.isNotEmpty()) {
                    IconButton(onClick = { onSearchChange("") }) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = "Clear search",
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
            },
            singleLine = true,
            shape = RoundedCornerShape(16.dp),
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surface,
                unfocusedContainerColor = MaterialTheme.colorScheme.surface.copy(alpha = 0.85f)
            ),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp)
                .testTag("history_search_input")
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            CompactFilterChip(
                label = stringResource(R.string.filter_all),
                selected = serviceFilter == ServiceFilter.ALL,
                onClick = { onFilterChange(ServiceFilter.ALL) },
                modifier = Modifier.weight(1f)
            )
            CompactFilterChip(
                label = stringResource(R.string.filter_hellofresh),
                selected = serviceFilter == ServiceFilter.HELLO_FRESH,
                onClick = { onFilterChange(ServiceFilter.HELLO_FRESH) },
                modifier = Modifier.weight(1f)
            )
            CompactFilterChip(
                label = stringResource(R.string.filter_yellowpicnic),
                selected = serviceFilter == ServiceFilter.YELLOW_PICNIC,
                onClick = { onFilterChange(ServiceFilter.YELLOW_PICNIC) },
                modifier = Modifier.weight(1f)
            )
        }

        if (yearJumpTargets.size >= 2) {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth()
            ) {
                items(
                    items = yearJumpTargets.entries.toList(),
                    key = { it.key }
                ) { (year, index) ->
                    val isCurrent = year == activeYear
                    Surface(
                        modifier = Modifier
                            .height(28.dp)
                            .clip(CircleShape)
                            .clickable { onJumpToYear(index) },
                        shape = CircleShape,
                        color = if (isCurrent) {
                            MaterialTheme.colorScheme.secondaryContainer
                        } else {
                            MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f)
                        },
                        border = if (isCurrent) {
                            BorderStroke(1.dp, MaterialTheme.colorScheme.secondary.copy(alpha = 0.45f))
                        } else {
                            null
                        }
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier.padding(horizontal = 12.dp)
                        ) {
                            Text(
                                text = year.toString(),
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.Medium,
                                color = if (isCurrent) {
                                    MaterialTheme.colorScheme.onSecondaryContainer
                                } else {
                                    MaterialTheme.colorScheme.onSurfaceVariant
                                }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CompactFilterChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier
            .height(34.dp)
            .clip(CircleShape)
            .clickable(onClick = onClick),
        shape = CircleShape,
        color = if (selected) {
            MaterialTheme.colorScheme.primary
        } else {
            MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.65f)
        },
        border = if (selected) {
            null
        } else {
            BorderStroke(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.35f))
        }
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier.padding(horizontal = 8.dp)
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                color = if (selected) {
                    MaterialTheme.colorScheme.onPrimary
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun HistoryMonthHeader(
    label: String,
    mealCount: Int,
    modifier: Modifier = Modifier
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(top = 8.dp, bottom = 2.dp, start = 2.dp, end = 2.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.primary
        )
        Text(
            text = if (mealCount == 1) "1 meal" else "$mealCount meals",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun CompactHistoryMealCard(
    entry: HistoryMealEntry,
    defaultRaterNames: RaterNames,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val isDark = isSystemInDarkTheme()
    val isHelloFresh = entry.isHelloFresh

    val cardSurface = when {
        isHelloFresh && isDark -> HelloFreshCardSurfaceDark
        isHelloFresh && !isDark -> HelloFreshCardSurfaceLight
        !isHelloFresh && isDark -> YellowPicnicCardSurfaceDark
        else -> YellowPicnicCardSurfaceLight
    }
    val cardBorder = when {
        isHelloFresh && isDark -> HelloFreshBorderDark.copy(alpha = 0.35f)
        isHelloFresh && !isDark -> HelloFreshBorderLight.copy(alpha = 0.38f)
        !isHelloFresh && isDark -> YellowPicnicBorderDark.copy(alpha = 0.38f)
        else -> YellowPicnicBorderLight.copy(alpha = 0.42f)
    }
    val serviceTint = when {
        isHelloFresh && isDark -> HelloFreshTextDark
        isHelloFresh && !isDark -> HelloFreshTextLight
        !isHelloFresh && isDark -> YellowPicnicTextDark
        else -> YellowPicnicTextLight
    }

    val rater1Label = entry.rater1Name?.takeIf { it.isNotBlank() } ?: defaultRaterNames.rater1
    val rater2Label = entry.rater2Name?.takeIf { it.isNotBlank() } ?: defaultRaterNames.rater2

    Card(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = cardSurface),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp),
        border = BorderStroke(1.dp, cardBorder)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(10.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            HistoryMealThumbnail(
                entry = entry,
                modifier = Modifier
                    .size(66.dp)
                    .clip(RoundedCornerShape(12.dp))
            )

            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.Top
                ) {
                    Text(
                        text = entry.displayMealName,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(modifier = Modifier.width(6.dp))
                    Surface(
                        shape = CircleShape,
                        color = if (entry.count > 1) {
                            MaterialTheme.colorScheme.primaryContainer
                        } else {
                            MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f)
                        }
                    ) {
                        Text(
                            text = "×${entry.count}",
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            color = if (entry.count > 1) {
                                MaterialTheme.colorScheme.onPrimaryContainer
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp)
                        )
                    }
                }

                Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = if (isHelloFresh) {
                            stringResource(R.string.badge_hellofresh)
                        } else {
                            stringResource(R.string.badge_yellowpicnic)
                        },
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = serviceTint
                    )
                    Text(
                        text = "•",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Text(
                        text = entry.displayDate,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    if (entry.hasRatings) {
                        val r1 = entry.rater1.ifBlank { "-" }
                        val r2 = entry.rater2.ifBlank { "-" }
                        Text(
                            text = "$rater1Label $r1 · $rater2Label $r2",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        if (entry.average.isNotBlank() && entry.average != "-") {
                            Spacer(modifier = Modifier.width(6.dp))
                            Surface(
                                shape = CircleShape,
                                color = MaterialTheme.colorScheme.secondaryContainer
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(3.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.Star,
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.secondary,
                                        modifier = Modifier.size(12.dp)
                                    )
                                    Text(
                                        text = entry.average,
                                        style = MaterialTheme.typography.labelSmall,
                                        fontWeight = FontWeight.Bold,
                                        color = MaterialTheme.colorScheme.onSecondaryContainer
                                    )
                                }
                            }
                        }
                    } else {
                        Text(
                            text = stringResource(R.string.history_unrated_label),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.75f)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun HistoryMealThumbnail(
    entry: HistoryMealEntry,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val imageUrl = entry.imageUrl

    if (!imageUrl.isNullOrBlank()) {
        val request = remember(imageUrl) {
            ImageRequest.Builder(context)
                .data(imageUrl)
                .size(200)
                .crossfade(true)
                .build()
        }
        SubcomposeAsyncImage(
            model = request,
            contentDescription = entry.displayMealName,
            contentScale = ContentScale.Crop,
            modifier = modifier,
            loading = { HistoryThumbnailFallback(entry = entry, modifier = Modifier.fillMaxSize()) },
            error = { HistoryThumbnailFallback(entry = entry, modifier = Modifier.fillMaxSize()) }
        )
    } else {
        HistoryThumbnailFallback(entry = entry, modifier = modifier)
    }
}

@Composable
private fun HistoryThumbnailFallback(
    entry: HistoryMealEntry,
    modifier: Modifier = Modifier
) {
    if (entry.isHelloFresh) {
        Box(
            modifier = modifier.background(
                Brush.linearGradient(listOf(Color(0xFF91C11E), Color(0xFF6FA314)))
            ),
            contentAlignment = Alignment.Center
        ) {
            Surface(
                shape = CircleShape,
                color = Color.White,
                modifier = Modifier.size(38.dp)
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Image(
                        painter = painterResource(id = R.drawable.ic_hellofresh_lime),
                        contentDescription = null,
                        modifier = Modifier.size(26.dp)
                    )
                }
            }
        }
        return
    }

    val gradients = listOf(
        Color(0xFFF6D365) to Color(0xFFFDA085),
        Color(0xFFE07A5F) to Color(0xFFF2CC8F),
        Color(0xFF81B29A) to Color(0xFFB7E4C7),
        Color(0xFFD4A373) to Color(0xFFE9EDC9),
        Color(0xFFE5989B) to Color(0xFFFFCDB2)
    )
    val pair = gradients[abs(entry.displayMealName.hashCode()) % gradients.size]
    val icon = pickCompactDishIcon(entry.displayMealName)

    Box(
        modifier = modifier.background(Brush.linearGradient(listOf(pair.first, pair.second))),
        contentAlignment = Alignment.Center
    ) {
        Surface(
            shape = CircleShape,
            color = Color.White.copy(alpha = 0.88f),
            modifier = Modifier.size(36.dp)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = Color(0xFF78350F),
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}

private fun pickCompactDishIcon(mealName: String): ImageVector {
    val lower = mealName.lowercase()
    return when {
        lower.contains("soup") || lower.contains("khao soi") || lower.contains("chowder") || lower.contains("broth") ->
            Icons.Default.SoupKitchen
        lower.contains("noodle") || lower.contains("ramen") || lower.contains("linguine") ||
            lower.contains("spaghetti") || lower.contains("rigatoni") || lower.contains("pasta") ||
            lower.contains("yakisoba") ->
            Icons.Default.RamenDining
        lower.contains("bowl") || lower.contains("rice") || lower.contains("risotto") ||
            lower.contains("orzotto") || lower.contains("bibimbap") ->
            Icons.Default.RiceBowl
        lower.contains("sandwich") || lower.contains("burger") || lower.contains("sando") ||
            lower.contains("taco") || lower.contains("banh mi") || lower.contains("roll") ->
            Icons.Default.DinnerDining
        else -> Icons.Default.LocalDining
    }
}

@Composable
private fun DateFastScrollbar(
    listState: LazyListState,
    items: List<HistoryListItem>,
    modifier: Modifier = Modifier
) {
    val coroutineScope = rememberCoroutineScope()
    val density = LocalDensity.current

    var isDragging by remember { mutableStateOf(false) }
    var showBubble by remember { mutableStateOf(false) }
    var bubblePulse by remember { mutableIntStateOf(0) }
    var dragFraction by remember { mutableFloatStateOf(0f) }

    LaunchedEffect(isDragging, bubblePulse) {
        if (isDragging) {
            showBubble = true
        } else if (showBubble) {
            delay(650L)
            showBubble = false
        }
    }

    val totalCount = items.size
    val listFraction by remember(totalCount) {
        derivedStateOf {
            if (totalCount <= 1) {
                0f
            } else {
                val visibleCount = listState.layoutInfo.visibleItemsInfo.size.coerceAtLeast(1)
                val maxScrollIndex = (totalCount - visibleCount).coerceAtLeast(1)
                (listState.firstVisibleItemIndex.toFloat() / maxScrollIndex.toFloat()).coerceIn(0f, 1f)
            }
        }
    }

    val effectiveFraction = if (isDragging) dragFraction else listFraction
    val activeIndex = (effectiveFraction * (totalCount - 1).coerceAtLeast(0))
        .roundToInt()
        .coerceIn(0, (totalCount - 1).coerceAtLeast(0))
    val activeLabel = items.getOrNull(activeIndex)?.scrubLabel.orEmpty()

    val thumbWidth by animateDpAsState(
        targetValue = if (isDragging) 10.dp else 5.dp,
        label = "scrollbar_thumb_width"
    )
    val thumbHeight = 46.dp

    BoxWithConstraints(
        modifier = modifier
            .fillMaxWidth()
            .testTag("history_fast_scrollbar"),
        contentAlignment = Alignment.TopEnd
    ) {
        val trackHeightPx = with(density) { maxHeight.toPx() }.coerceAtLeast(1f)
        val thumbHeightPx = with(density) { thumbHeight.toPx() }
        val usableTrackPx = (trackHeightPx - thumbHeightPx).coerceAtLeast(1f)
        val thumbOffsetPx = (effectiveFraction * usableTrackPx).roundToInt()

        fun scrubToY(yPx: Float) {
            val fraction = ((yPx - thumbHeightPx / 2f) / usableTrackPx).coerceIn(0f, 1f)
            dragFraction = fraction
            val targetIdx = (fraction * (totalCount - 1).coerceAtLeast(0))
                .roundToInt()
                .coerceIn(0, (totalCount - 1).coerceAtLeast(0))
            coroutineScope.launch {
                listState.scrollToItem(targetIdx)
            }
        }

        // Touch & drag hit zone on the right edge only (doesn't intercept touches on meal cards)
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .width(36.dp)
                .fillMaxHeight()
                .pointerInput(totalCount, usableTrackPx) {
                    detectTapGestures { offset ->
                        scrubToY(offset.y)
                        showBubble = true
                        bubblePulse++
                    }
                }
                .pointerInput(totalCount, usableTrackPx) {
                    detectVerticalDragGestures(
                        onDragStart = { offset ->
                            isDragging = true
                            scrubToY(offset.y)
                        },
                        onDragEnd = {
                            isDragging = false
                            bubblePulse++
                        },
                        onDragCancel = {
                            isDragging = false
                            bubblePulse++
                        },
                        onVerticalDrag = { change, _ ->
                            change.consume()
                            scrubToY(change.position.y)
                        }
                    )
                }
        ) {
            // Subtle vertical track line
            Box(
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .padding(end = 5.dp)
                    .width(3.dp)
                    .fillMaxHeight()
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f))
            )

            // Draggable thumb
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(end = if (isDragging) 2.dp else 4.dp)
                    .offset { IntOffset(0, thumbOffsetPx) }
                    .width(thumbWidth)
                    .height(thumbHeight)
                    .clip(CircleShape)
                    .background(
                        if (isDragging) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            MaterialTheme.colorScheme.primary.copy(alpha = 0.65f)
                        }
                    )
            )
        }

        // Floating Date / Year callout bubble to the left of the thumb
        AnimatedVisibility(
            visible = showBubble && activeLabel.isNotBlank(),
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier
                .align(Alignment.TopEnd)
                .padding(end = 42.dp)
                .offset {
                    IntOffset(
                        x = 0,
                        y = (thumbOffsetPx + (thumbHeightPx / 2f) - with(density) { 18.dp.toPx() })
                            .roundToInt()
                            .coerceIn(0, (trackHeightPx - with(density) { 36.dp.toPx() }).roundToInt().coerceAtLeast(0))
                    )
                }
        ) {
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = MaterialTheme.colorScheme.primary,
                shadowElevation = 6.dp
            ) {
                Text(
                    text = activeLabel,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onPrimary,
                    maxLines = 1,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp)
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HistoryMealDetailSheet(
    entry: HistoryMealEntry,
    defaultRaterNames: RaterNames,
    onDismiss: () -> Unit,
    onOpenRecipe: (String) -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val rater1Label = entry.rater1Name?.takeIf { it.isNotBlank() } ?: defaultRaterNames.rater1
    val rater2Label = entry.rater2Name?.takeIf { it.isNotBlank() } ?: defaultRaterNames.rater2

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            val context = LocalContext.current
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(170.dp)
                    .clip(RoundedCornerShape(20.dp))
            ) {
                if (!entry.imageUrl.isNullOrBlank()) {
                    val req = remember(entry.imageUrl) {
                        ImageRequest.Builder(context)
                            .data(entry.imageUrl)
                            .crossfade(true)
                            .build()
                    }
                    SubcomposeAsyncImage(
                        model = req,
                        contentDescription = entry.displayMealName,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                        loading = { HistoryThumbnailFallback(entry = entry, modifier = Modifier.fillMaxSize()) },
                        error = { HistoryThumbnailFallback(entry = entry, modifier = Modifier.fillMaxSize()) }
                    )
                } else {
                    HistoryThumbnailFallback(entry = entry, modifier = Modifier.fillMaxSize())
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    ServiceBadge(tab = entry.tab)
                    Surface(
                        shape = CircleShape,
                        color = MaterialTheme.colorScheme.primaryContainer
                    ) {
                        Text(
                            text = if (entry.count == 1) "Ordered 1 time" else "Ordered ${entry.count} times",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                        )
                    }
                }

                if (!entry.recipeUrl.isNullOrBlank()) {
                    OutlinedButton(
                        onClick = { onOpenRecipe(entry.recipeUrl) },
                        shape = RoundedCornerShape(12.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.OpenInNew,
                            contentDescription = stringResource(R.string.action_open_recipe),
                            modifier = Modifier.size(15.dp)
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            text = stringResource(R.string.action_open_recipe),
                            style = MaterialTheme.typography.labelMedium
                        )
                    }
                }
            }

            Text(
                text = entry.displayMealName,
                style = MaterialTheme.typography.headlineSmall,
                color = MaterialTheme.colorScheme.onSurface
            )

            HorizontalDivider(color = MaterialTheme.colorScheme.outline.copy(alpha = 0.28f))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                ScoreSummaryTile(
                    label = rater1Label,
                    score = entry.rater1.ifBlank { "-" },
                    modifier = Modifier.weight(1f)
                )
                ScoreSummaryTile(
                    label = rater2Label,
                    score = entry.rater2.ifBlank { "-" },
                    modifier = Modifier.weight(1f)
                )
                ScoreSummaryTile(
                    label = "Average",
                    score = entry.average.ifBlank { "-" },
                    highlighted = true,
                    modifier = Modifier.weight(1f)
                )
            }

            if (entry.notes.isNotBlank()) {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)
                    ) {
                        Text(
                            text = "Notes",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = entry.notes,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
            }

            val datesToDisplay = entry.allDates.ifEmpty { listOfNotNull(entry.date.takeIf { it.isNotBlank() }) }
            if (datesToDisplay.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.CalendarMonth,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(16.dp)
                        )
                        Text(
                            text = if (datesToDisplay.size == 1) "Date Delivered / Eaten" else "Dates Delivered / Eaten",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(datesToDisplay) { rawDate ->
                            Surface(
                                shape = CircleShape,
                                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.7f),
                                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.3f))
                            ) {
                                Text(
                                    text = HistoryMealEntry.formatDisplayDate(rawDate),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ScoreSummaryTile(
    label: String,
    score: String,
    modifier: Modifier = Modifier,
    highlighted: Boolean = false
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(14.dp),
        color = if (highlighted) {
            MaterialTheme.colorScheme.secondaryContainer
        } else {
            MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f)
        }
    ) {
        Column(
            modifier = Modifier.padding(vertical = 10.dp, horizontal = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = if (highlighted) {
                    MaterialTheme.colorScheme.onSecondaryContainer
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            Text(
                text = score,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = if (highlighted) {
                    MaterialTheme.colorScheme.onSecondaryContainer
                } else {
                    MaterialTheme.colorScheme.onSurface
                }
            )
        }
    }
}

@Composable
private fun HistoryEmptyView(
    hasSearchOrFilter: Boolean,
    onClear: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier.size(68.dp)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = Icons.Default.History,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(34.dp)
                )
            }
        }
        Spacer(modifier = Modifier.height(14.dp))
        Text(
            text = if (hasSearchOrFilter) "No Matching Meals" else "No Meal History Yet",
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.onBackground,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = if (hasSearchOrFilter) {
                "Try a different search term or clear your service filter."
            } else {
                "Delivered and rated meals from your Google Sheet will appear here chronologically."
            },
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
        if (hasSearchOrFilter) {
            Spacer(modifier = Modifier.height(16.dp))
            Button(onClick = onClear) {
                Text("Clear Search & Filters")
            }
        }
    }
}

@Composable
private fun HistoryErrorView(
    message: String,
    onRetry: () -> Unit
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.errorContainer,
            modifier = Modifier.size(64.dp)
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = Icons.Default.ErrorOutline,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.error,
                    modifier = Modifier.size(34.dp)
                )
            }
        }
        Spacer(modifier = Modifier.height(14.dp))
        Text(
            text = stringResource(R.string.history_error_title),
            style = MaterialTheme.typography.titleLarge,
            color = MaterialTheme.colorScheme.onBackground,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            text = message,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center
        )
        Spacer(modifier = Modifier.height(18.dp))
        Button(onClick = onRetry) {
            Text(stringResource(R.string.action_retry))
        }
    }
}
