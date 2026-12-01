// Marquis Shield stand-in for the Google IMA HTML5 SDK (imasdk.googleapis.com/js/sdkloader/ima3.js), written
// for Marquis from the SDK's public API reference. Video players that use IMA wait for it before playing; when the
// SDK is blocked they can stall. This stand-in answers every ad request with "no ad" (AdError 1009, empty VAST
// response), which IMA players handle by playing the video itself. It loads nothing and shows nothing.
(function () {
    'use strict';
    const w = window;
    if (w.google && w.google.ima && w.google.ima.__marquis) return;
    const noop = function () {};

    class Dispatcher {
        constructor() { this._l = {}; }
        addEventListener(types, fn, capture, context) {
            for (const t of [].concat(types)) (this._l[t] ||= []).push({ fn, context });
        }
        removeEventListener(types, fn) {
            for (const t of [].concat(types)) this._l[t] = (this._l[t] || []).filter(l => l.fn !== fn);
        }
        _fire(type, event) {
            for (const l of (this._l[type] || []).slice()) {
                try { l.fn.call(l.context || this, event); } catch (e) { setTimeout(() => { throw e; }); }
            }
        }
    }

    const AdErrorType = { AD_LOAD: 'adLoadError', AD_PLAY: 'adPlayError' };
    const ErrorCode = { VAST_EMPTY_RESPONSE: 1009, UNKNOWN_ERROR: 900, VAST_LOAD_TIMEOUT: 301, VAST_NO_ADS_AFTER_WRAPPER: 303 };
    class AdError {
        constructor(code, message, type) { this._code = code; this._message = message; this._type = type; }
        getErrorCode() { return this._code; }
        getVastErrorCode() { return this._code; }
        getMessage() { return this._message; }
        getType() { return this._type; }
        getInnerError() { return null; }
        toString() { return `AdError ${this._code}: ${this._message}`; }
    }
    AdError.ErrorCode = ErrorCode;
    AdError.Type = AdErrorType;

    class AdErrorEvent {
        constructor(error, context) { this._error = error; this._context = context; this.type = AdErrorEvent.Type.AD_ERROR; }
        getError() { return this._error; }
        getUserRequestContext() { return this._context === undefined ? {} : this._context; }
    }
    AdErrorEvent.Type = { AD_ERROR: 'adError' };

    class AdEvent {
        constructor(type) { this.type = type; }
        getAd() { return null; }
        getAdData() { return {}; }
    }
    AdEvent.Type = {
        AD_BREAK_READY: 'adBreakReady', AD_BUFFERING: 'adBuffering', AD_CAN_PLAY: 'adCanPlay', AD_METADATA: 'adMetadata',
        AD_PROGRESS: 'adProgress', ALL_ADS_COMPLETED: 'allAdsCompleted', CLICK: 'click', COMPLETE: 'complete',
        CONTENT_PAUSE_REQUESTED: 'contentPauseRequested', CONTENT_RESUME_REQUESTED: 'contentResumeRequested',
        DURATION_CHANGE: 'durationChange', FIRST_QUARTILE: 'firstQuartile', IMPRESSION: 'impression', INTERACTION: 'interaction',
        LINEAR_CHANGED: 'linearChanged', LOADED: 'loaded', LOG: 'log', MIDPOINT: 'midpoint', PAUSED: 'pause', RESUMED: 'resume',
        SKIPPABLE_STATE_CHANGED: 'skippableStateChanged', SKIPPED: 'skip', STARTED: 'start', THIRD_QUARTILE: 'thirdQuartile',
        USER_CLOSE: 'userClose', VIDEO_CLICKED: 'videoClicked', VIDEO_ICON_CLICKED: 'videoIconClicked', VOLUME_CHANGED: 'volumeChange',
        VOLUME_MUTED: 'mute',
    };

    // Never handed out (every request fails), but players may reference it.
    class AdsManager extends Dispatcher {
        init() {} start() {} stop() {} pause() {} resume() {} skip() {} destroy() {} discardAdBreak() {} focus() {}
        resize() {} setVolume() {} updateAdsRenderingSettings() {} configureAdsManager() {} clicked() {}
        getAdSkippableState() { return false; } getCuePoints() { return []; } getRemainingTime() { return 0; }
        getVolume() { return 1; } isCustomClickTrackingUsed() { return false; } isCustomPlaybackUsed() { return false; }
    }

    class AdsManagerLoadedEvent {
        constructor() { this.type = AdsManagerLoadedEvent.Type.ADS_MANAGER_LOADED; }
        getAdsManager() { return new AdsManager(); }
        getUserRequestContext() { return {}; }
    }
    AdsManagerLoadedEvent.Type = { ADS_MANAGER_LOADED: 'adsManagerLoaded' };

    class ImaSdkSettings {
        constructor() { this._s = { locale: 'en', numRedirects: 4, playerType: '', playerVersion: '', ppid: '', sessionId: '' }; }
        getCompanionBackfill() { return 'always'; } getDisableCustomPlaybackForIOS10Plus() { return false; }
        getFeatureFlags() { return {}; } getLocale() { return this._s.locale; } getNumRedirects() { return this._s.numRedirects; }
        getPlayerType() { return this._s.playerType; } getPlayerVersion() { return this._s.playerVersion; }
        getPpid() { return this._s.ppid; } getSessionId() { return this._s.sessionId; } getVpaidMode() { return 0; }
        isCookiesEnabled() { return false; } isVpaidAdapter() { return false; }
        setAutoPlayAdBreaks() {} setCompanionBackfill() {} setCookiesEnabled() {} setDisableCustomPlaybackForIOS10Plus() {}
        setFeatureFlags() {} setIsVpaidAdapter() {} setPageCorrelator() {} setStreamCorrelator() {} setVpaidAllowed() {}
        setVpaidMode() {} setSessionId(v) { this._s.sessionId = v; }
        setLocale(v) { this._s.locale = v; } setNumRedirects(v) { this._s.numRedirects = v; }
        setPlayerType(v) { this._s.playerType = v; } setPlayerVersion(v) { this._s.playerVersion = v; } setPpid(v) { this._s.ppid = v; }
    }
    ImaSdkSettings.CompanionBackfillMode = { ALWAYS: 'always', ON_MASTER_AD: 'on_master_ad' };
    ImaSdkSettings.VpaidMode = { DISABLED: 0, ENABLED: 1, INSECURE: 2 };
    const settings = new ImaSdkSettings();

    class AdDisplayContainer {
        constructor(container, video) { this.container = container; this.video = video; }
        initialize() {} destroy() {}
    }

    class AdsLoader extends Dispatcher {
        constructor(container) { super(); this.container = container; }
        getSettings() { return settings; }
        getVersion() { return api.VERSION; }
        contentComplete() {}
        destroy() { this._l = {}; }
        // Every request ends in "no ad", asynchronously as the real SDK would answer.
        requestAds(request, context) {
            setTimeout(() => this._fire(AdErrorEvent.Type.AD_ERROR,
                new AdErrorEvent(new AdError(ErrorCode.VAST_EMPTY_RESPONSE, 'No ads (Marquis Shield)', AdErrorType.AD_LOAD), context)), 0);
        }
    }

    class AdsRequest {
        constructor() {
            this.adTagUrl = ''; this.adsResponse = null; this.linearAdSlotWidth = 0; this.linearAdSlotHeight = 0;
            this.nonLinearAdSlotWidth = 0; this.nonLinearAdSlotHeight = 0; this.forceNonLinearFullSlot = false;
            this.vastLoadTimeout = 5000; this.contentDuration = 0; this.contentKeywords = []; this.contentTitle = '';
        }
        setAdWillAutoPlay() {} setAdWillPlayMuted() {} setContinuousPlayback() {}
    }

    class AdsRenderingSettings {
        constructor() {
            this.autoAlign = true; this.bitrate = -1; this.enablePreloading = false; this.loadVideoTimeout = 8000;
            this.mimeTypes = null; this.playAdsAfterTime = -1; this.restoreCustomPlaybackStateOnAdBreakComplete = false;
            this.uiElements = null; this.useStyledLinearAds = false; this.useStyledNonLinearAds = false;
        }
    }
    AdsRenderingSettings.AUTO_SCALE = -1;

    class CompanionAdSelectionSettings {}
    CompanionAdSelectionSettings.CreativeType = { ALL: 'All', FLASH: 'Flash', IMAGE: 'Image' };
    CompanionAdSelectionSettings.ResourceType = { ALL: 'All', HTML: 'Html', IFRAME: 'IFrame', STATIC: 'Static' };
    CompanionAdSelectionSettings.SizeCriteria = { IGNORE: 'IgnoreSize', SELECT_EXACT_MATCH: 'SelectExactMatch', SELECT_NEAR_MATCH: 'SelectNearMatch' };

    const api = {
        __marquis: true,
        VERSION: '3.0.0',
        settings,
        AdDisplayContainer, AdError, AdErrorEvent, AdEvent, AdsLoader, AdsManager, AdsManagerLoadedEvent, AdsRenderingSettings,
        AdsRequest, CompanionAdSelectionSettings, ImaSdkSettings,
        OmidAccessMode: { DOMAIN: 'domain', FULL: 'full', LIMITED: 'limited' },
        OmidVerificationVendor: {},
        UiElements: { AD_ATTRIBUTION: 'adAttribution', COUNTDOWN: 'countdown' },
        ViewMode: { FULLSCREEN: 'fullscreen', NORMAL: 'normal' },
        UniversalAdIdInfo: noop, CompanionAd: noop, Ad: noop, AdPodInfo: noop,
    };
    w.google = w.google || {};
    w.google.ima = api;
})();
