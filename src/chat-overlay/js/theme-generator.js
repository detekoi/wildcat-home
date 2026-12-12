import { addTheme, getThemes, availableThemes, currentThemeIndex, setCurrentThemeIndex, updateThemeDetails, scrollToThemeCard, onCarouselReady } from './theme-carousel.js';
import { getProxyBaseUrl } from './modules/scene-sync-manager.js';
import { UIHelpers } from './modules/ui-helpers.js';


/**
 * AI Theme Generator for Twitch Chat Overlay
 * 
 * This module handles communication with the Theme Proxy service to generate themes based on user prompts.
 * It includes logic for API calls, error handling, retries, image compression, and UI updates.
 */

    // DOM elements related to AI theme generation
    const themePromptInput = document.getElementById('theme-prompt');
    let generateThemeBtn = document.getElementById('generate-theme-btn');
    const themeLoadingIndicator = document.getElementById('theme-loading-indicator');
    const generatedThemeResult = document.getElementById('generated-theme-result');
    const generatedThemeName = document.getElementById('generated-theme-name');
    const loadingStatus = document.getElementById('loading-status');
    const generateImageCheckbox = document.getElementById('generate-bg-image');
    const generationError = document.getElementById('theme-generation-error');

    // Constants
    const MAX_RETRIES = 3; // Failed requests before the generator stops
    const INITIAL_DELAY = 1000; // ms
    const MAX_DELAY = 8000; // ms

    // The proxy asks for a retry while the attempt number is below its
    // MAX_RETRY_ATTEMPTS (3). At attempt 3 it stops the retries. If only the
    // background image is missing, it then returns a color-only theme. If it
    // has no theme data at attempt 3, it returns an error, and that error
    // counts as a failed request here. The client must send attempts 0 to 3.
    const PROXY_FINAL_ATTEMPT = 3;

    const PROXY_API_URL = `${getProxyBaseUrl()}/generate-theme`;

    // True from the start of a generation until the panel shows the result.
    let isGenerating = false;

    // --- Wait for theme carousel to be ready ---
    // The ready event usually fires before this module runs, so a plain
    // event listener here never ran. onCarouselReady() handles both orders.
    onCarouselReady(initializeGenerator);

    function initializeGenerator() {
        console.log("Theme Generator Initializing (after carousel ready)...");

        // --- Now add event listeners ---
        if (generateThemeBtn) {
            // --- Force Re-attachment --- 
            // Clone the button to remove all existing listeners
            const oldBtn = generateThemeBtn;
            const newBtn = oldBtn.cloneNode(true);
            oldBtn.parentNode.replaceChild(newBtn, oldBtn);
            // Update our reference to the new button
            generateThemeBtn = newBtn; // IMPORTANT: Update the reference
            console.log('[theme-generator] Cloned generate button to remove old listeners.');
            // --- End Force Re-attachment ---

            generateThemeBtn.addEventListener('click', startGenerationFromPrompt);
        }

        if (themePromptInput) {
            themePromptInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') startGenerationFromPrompt();
            });
        }
        console.log("Theme Generator Initialized and listeners attached.");
    }

    /**
     * Shows an error in the panel. The generator does not use alert(),
     * because an OBS browser source does not show it.
     * @param {string} message - The text to show. An empty string hides the error.
     */
    function showGenerationError(message) {
        if (generationError) generationError.textContent = message;
    }

    /**
     * Sends a message to the chat area through the bridge that chat.js adds.
     * @param {string} message
     */
    function reportToChat(message) {
        if (typeof window.addSystemMessage === 'function') {
            window.addSystemMessage(message);
        }
    }

    /**
     * Starts a generation from the text in the prompt field. The button and
     * the Enter key both call this function.
     */
    function startGenerationFromPrompt() {
        if (!themePromptInput || isGenerating) return;
        const prompt = themePromptInput.value.trim();
        if (prompt) {
            generateThemeWithRetry(prompt);
        } else {
            showGenerationError('Enter a game or a vibe for the theme.');
        }
    }

    /**
     * Generates a theme for the configuration panel and shows the progress.
     * @param {string} prompt - The user's prompt for the theme.
     */
    async function generateThemeWithRetry(prompt) {
        if (isGenerating) return;
        if (!themeLoadingIndicator || !generateThemeBtn || !loadingStatus || !generateImageCheckbox) {
            console.error('Required UI elements for loading state not found.');
            return;
        }

        isGenerating = true;
        showGenerationError('');
        themeLoadingIndicator.style.display = 'flex';
        if (generatedThemeResult) generatedThemeResult.style.display = 'none';
        generateThemeBtn.disabled = true;
        loadingStatus.textContent = 'Generating...';

        const finish = () => {
            themeLoadingIndicator.style.display = 'none';
            generateThemeBtn.disabled = false;
            isGenerating = false;
        };

        try {
            const { themeData, compressedImage, imageCompressionFailed } = await generateThemeApi({
                prompt,
                generateImage: generateImageCheckbox.checked,
                onStatusUpdate: (message) => { loadingStatus.textContent = message; }
            });

            if (imageCompressionFailed) {
                reportToChat('⚠️ Warning: Background image compression failed.');
            }

            // processAndAddTheme() returns null if it cannot add the theme.
            const addedTheme = processAndAddTheme(themeData, compressedImage, { recordActive: true });
            if (!addedTheme) {
                throw new Error('The theme was not added to your collection.');
            }

            loadingStatus.textContent = 'Done!';
            setTimeout(() => {
                finish();
                if (generatedThemeName && generatedThemeResult) {
                    generatedThemeName.textContent = addedTheme.name || 'Generated Theme';
                    generatedThemeResult.style.display = 'block';
                }
            }, 1000); // Show "Done!" for a second
        } catch (error) {
            console.error('Theme generation failed:', error);
            finish();
            const details = error && error.message ? error.message : 'Unknown error.';
            showGenerationError(`The theme generation failed. ${details}`);
            reportToChat(`❌ Error generating theme: ${details}`);
        }
    }

    /**
     * Calls the local Theme Proxy service to generate theme properties and potentially a background image.
     * @param {string} userPrompt - The user's input prompt.
     * @param {boolean} generateImage - Whether to request a background image.
     * @param {number} attempt - The current attempt number (for proxy retry logic).
     * @param {Object | null} previousThemeData - Theme data from a previous (potentially image-less) attempt.
     * @returns {Promise<{themeData: Object, backgroundImage: Object | null, retry: boolean, message: string | null}>} - Response from the proxy.
     */
    async function generateThemeViaProxy(userPrompt, generateImage, attempt = 0, previousThemeData = null) {
        console.log(`Calling Theme Proxy (Attempt ${attempt}). Requesting image: ${generateImage}`);

        const requestBody = {
            prompt: userPrompt,
            attempt: attempt,
            themeType: generateImage ? 'image' : 'color', // Use checkbox state
            previousThemeData: previousThemeData // Send previous data if available
        };

        console.log('[theme-generator] Sending request to proxy with body:', JSON.stringify(requestBody));

        const response = await fetch(PROXY_API_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json' // Ensure we accept JSON
            },
            body: JSON.stringify(requestBody)
        });

        console.log(`[theme-generator] Fetch response status: ${response.status}`);

        // Handle 202 Accepted for retries
        if (response.status === 202) {
            const responseData = await response.json();
            console.log('Proxy requested retry:', responseData.message);
            return { ...responseData, retry: true }; // Ensure retry flag is set
        }

        if (!response.ok) {
            let errorDetails = `Proxy Error (${response.status}): ${response.statusText}`;
            try {
                const errorBody = await response.json();
                errorDetails += `. ${errorBody.error || errorBody.details || JSON.stringify(errorBody)}`;
            } catch (e) {
                // If error body isn't JSON, try text
                try {
                    const textBody = await response.text();
                    errorDetails += `. ${textBody}`;
                } catch { }
            }
            console.error('Error response from proxy:', errorDetails);
            throw new Error(errorDetails);
        }

        // If response is OK (200), parse the final theme data
        const data = await response.json();
        console.log("Theme Proxy Response (Final):", data);

        // Basic validation of the proxy response structure
        if (!data || !data.themeData) {
            console.error('Invalid response structure from Proxy:', data);
            throw new Error('Invalid response structure from Theme Proxy.');
        }

        // Ensure expected fields are present in themeData
        if (!data.themeData.theme_name || !data.themeData.background_color || !data.themeData.border_color || !data.themeData.text_color || !data.themeData.username_color) {
            console.error('Missing required fields in themeData from Proxy:', data.themeData);
            throw new Error('Proxy returned incomplete theme data.');
        }

        // Return the successful response, ensuring retry is false
        return { ...data, retry: false };
    }

    /**
     * Compresses an image from a base64 data URL to a JPEG base64 data URL.
     * Reduces file size for localStorage.
     * @param {string} base64DataUrl - The original base64 data URL (e.g., PNG).
     * @param {number} quality - JPEG quality (0.0 to 1.0).
     * @returns {Promise<string>} A Promise that resolves with the compressed JPEG base64 data URL.
     */
    function compressImageToBase64JPEG(base64DataUrl, quality = 0.85) { // Default quality 85%
        return new Promise((resolve, reject) => {
            if (!base64DataUrl) {
                return reject(new Error("No base64 data URL provided for compression."));
            }

            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                // Optional: Limit canvas size for further compression and performance
                const MAX_DIMENSION = 1024; // Max width/height for the compressed image
                let width = img.width;
                let height = img.height;

                if (width === 0 || height === 0) {
                    return reject(new Error("Image has zero dimensions."));
                }

                if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
                    const ratio = Math.min(MAX_DIMENSION / width, MAX_DIMENSION / height);
                    width = Math.round(width * ratio);
                    height = Math.round(height * ratio);
                    console.log(`Resizing image for compression to ${width}x${height}`);
                }
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');

                // Draw the image onto the canvas (potentially resized)
                ctx.drawImage(img, 0, 0, width, height);

                try {
                    // Export the canvas content as JPEG data URL
                    const compressedDataUrl = canvas.toDataURL('image/jpeg', quality);
                    if (!compressedDataUrl || compressedDataUrl === 'data:,') {
                        throw new Error('Canvas toDataURL produced invalid output.');
                    }
                    console.log(`Image compressed from original size to ${compressedDataUrl.length} bytes (JPEG quality ${quality})`);
                    resolve(compressedDataUrl);
                } catch (error) {
                    console.error("Error converting canvas to JPEG:", error);
                    // Attempt fallback to PNG if JPEG fails (e.g., transparency issues)
                    try {
                        console.log("Attempting PNG fallback for compression...");
                        const pngDataUrl = canvas.toDataURL('image/png');
                        if (!pngDataUrl || pngDataUrl === 'data:,') {
                            throw new Error('Canvas toDataURL (PNG fallback) produced invalid output.');
                        }
                        console.warn("JPEG compression failed, falling back to PNG.", `PNG size: ${pngDataUrl.length} bytes`);
                        resolve(pngDataUrl); // Resolve with PNG if JPEG failed
                    } catch (pngError) {
                        console.error("Error converting canvas to PNG (fallback):", pngError);
                        reject(new Error(`Failed to convert canvas to JPEG or PNG: ${error.message}; ${pngError.message}`));
                    }
                }
            };
            img.onerror = (errorEvent) => {
                // Attempt to get more specific error info if possible
                let errorMsg = "Failed to load image from base64 data for compression.";
                if (errorEvent && typeof errorEvent === 'string') {
                    errorMsg += ` (${errorEvent})`;
                } else if (errorEvent && errorEvent.message) {
                    errorMsg += ` (${errorEvent.message})`;
                } else if (img.src && img.src.length < 200) { // Log short (potentially invalid) src
                    errorMsg += ` Invalid src? ${img.src}`;
                }
                console.error("Error loading image for compression:", errorMsg, errorEvent);
                reject(new Error(errorMsg));
            };

            // Start loading the image
            // Add check for valid base64 prefix
            if (typeof base64DataUrl === 'string' && base64DataUrl.startsWith('data:image')) {
                img.src = base64DataUrl;
            } else {
                reject(new Error("Invalid base64 data URL format provided."));
            }
        });
    }

    /**
     * Processes the generated theme data and adds it to the carousel.
     * @param {Object} themeData - The theme properties generated by the AI.
     * @param {string | null} compressedImageDataUrl - The compressed background image data URL, or null.
     * @param {Object} [options]
     * @param {boolean} [options.recordActive=false] - Record the theme as the
     *   active theme in the cloud library after the library stored it. Other
     *   pages on the same library then switch to it. The configuration panel
     *   sets this option. The scene creator does not, because it applies the
     *   theme to its own form only.
     * @returns {Object | null} The theme that the carousel added, or null if
     *   an error occurred.
     *
     * Dispatches `theme-generated-and-added` (detail: `{ themeValue }`) on the
     * document, which chat.js uses to apply the theme, and then
     * `theme-data-processed` (detail: `{ theme }`).
     */
    function processAndAddTheme(themeData, compressedImageDataUrl, { recordActive = false } = {}) {
        try {
            console.log(`Processing theme '${themeData.theme_name}' ${compressedImageDataUrl ? 'with' : 'without'} background image`);

            // Create unique theme ID
            const propsHash = `${themeData.background_color}-${themeData.border_color}-${themeData.text_color}-${themeData.username_color}`.replace(/[^a-z0-9]/gi, '').substring(0, 8);
            const newThemeValue = `generated-${Date.now()}-${propsHash}-${Math.floor(Math.random() * 1000)}`;

            // Check for existing themes with same name to add variant number
            const existingThemes = getThemes();

            // Cloud round-trips may predate originalThemeName being persisted, so
            // also match on the visible name (base or "(Variant N)" forms) — otherwise
            // a re-generated prompt reusing the same theme_name gets no suffix and
            // collides with the stored copy.
            // User-saved presets are excluded: they share this library but not the
            // AI's naming scheme, so a preset the user happened to call "Cyberpunk"
            // must not push a genuinely first-generation "Cyberpunk" to "(Variant 2)".
            const baseName = themeData.theme_name;
            const existingThemesWithSameName = existingThemes.filter(t =>
                !t.isUserPreset && (
                    t.originalThemeName === baseName ||
                    t.name === baseName ||
                    (typeof t.name === 'string' && t.name.startsWith(`${baseName} (Variant `))));

            const variantNum = existingThemesWithSameName.length;
            const nameSuffix = variantNum > 0 ? ` (Variant ${variantNum + 1})` : '';

            // Create the final theme object
            const theme = {
                name: themeData.theme_name + nameSuffix,
                value: newThemeValue,
                bgColor: themeData.background_color,
                borderColor: themeData.border_color,
                textColor: themeData.text_color,
                usernameColor: themeData.username_color,
                borderRadius: themeData.border_radius || 'Subtle',        // Preset name from proxy
                borderRadiusValue: themeData.border_radius_value || UIHelpers.getBorderRadiusValue(themeData.border_radius || 'Subtle'), // CSS value from proxy (or fallback)
                boxShadow: themeData.box_shadow || 'Soft',              // Preset name from proxy
                boxShadowValue: themeData.box_shadow_value || UIHelpers.getBoxShadowValue(themeData.box_shadow || 'Soft'),      // CSS value from proxy (or fallback)
                // Lowercased to match the config-schema preset slugs ('none'…'glow')
                textShadow: typeof themeData.text_shadow === 'string' ? themeData.text_shadow.toLowerCase() : undefined,
                timestampColor: themeData.timestamp_color || undefined,
                pronounBadgeColor: themeData.pronoun_badge_color || undefined,
                bgImageOpacity: typeof themeData.bg_image_opacity === 'number' ? themeData.bg_image_opacity : undefined,
                description: themeData.description,
                backgroundImage: compressedImageDataUrl, // Use compressed image
                fontFamily: themeData.font_family,
                isGoogleFont: themeData.isGoogleFont,
                googleFontFamily: themeData.googleFontFamily,
                isGenerated: true,
                originalThemeName: themeData.theme_name,
                variant: variantNum + 1
            };

            // Add the theme using the theme carousel's API
            {
                // Let the carousel handle its internal logic (like localStorage)
                const addedTheme = addTheme(theme, { recordActive });
                console.log("Theme added to carousel internal state:", addedTheme.name);

                // Dispatch an event for chat.js to handle theme application and display update
                const applyThemeEvent = new CustomEvent('theme-generated-and-added', {
                    detail: { themeValue: addedTheme.value },
                    bubbles: true, // Allow event to bubble up if needed
                    cancelable: true
                });
                console.log(`Dispatching theme-generated-and-added event for theme: ${addedTheme.value}`);
                document.dispatchEvent(applyThemeEvent);

                // Update the carousel UI to show the newly added theme (at index 0)
                // Note: We don't call applyAndScrollToTheme() here because the event listener
                // above already calls applyTheme(). We only need to update the UI.
                const themeIndex = 0; // New themes are added at index 0
                if (availableThemes && availableThemes[themeIndex]) {
                    // Update current theme index
                    setCurrentThemeIndex(themeIndex);

                    // Update theme details
                    updateThemeDetails(availableThemes[themeIndex]);

                    // Update active state on cards
                    const cards = document.querySelectorAll('.theme-card');
                    cards.forEach((card, i) => {
                        card.classList.toggle('active', i === themeIndex);
                    });

                    // Scroll the card into view
                    scrollToThemeCard(themeIndex);
                }

                // Dispatch event AFTER applying and updating display
                const themeProcessedEvent = new CustomEvent('theme-data-processed', {
                    detail: { theme }
                });
                document.dispatchEvent(themeProcessedEvent);
                console.log("Dispatched theme-data-processed event");

                return addedTheme;
            }

        } catch (error) {
            console.error('Error processing theme:', error);
            reportToChat(`❌ Error processing theme: ${error.message || 'Unknown error'}`);
            return null;
        }
    }

    /**
     * Generates a theme through the proxy. The configuration panel and the
     * scene creator both use this function. It does not add the theme to the
     * carousel, so one generation adds one theme only.
     * @param {Object} options
     * @param {string} options.prompt - The user's prompt for the theme.
     * @param {boolean} [options.generateImage] - Whether to request a background image.
     * @param {Function} [options.onStatusUpdate] - Receives progress text.
     * @returns {Promise<{themeData: Object, compressedImage: string | null, imageCompressionFailed: boolean}>}
     */
    async function generateThemeApi ({ prompt, generateImage = false, onStatusUpdate = () => { } }) {
        let attempt = 0;   // The attempt number that the proxy receives
        let failures = 0;  // Requests that failed with an error
        let delay = INITIAL_DELAY;
        let previousThemeData = null;

        const wait = async () => {
            await new Promise(resolve => setTimeout(resolve, delay));
            delay = Math.min(delay * 2, MAX_DELAY);
        };

        onStatusUpdate('Generating...');

        while (true) {
            let proxyResponse;
            try {
                proxyResponse = await generateThemeViaProxy(prompt, generateImage, attempt, previousThemeData);
            } catch (error) {
                failures++;
                console.error(`Theme generation request ${failures} failed:`, error);
                if (failures >= MAX_RETRIES) {
                    // The proxy sent theme data with an earlier retry request.
                    // Use it as a color-only theme.
                    if (previousThemeData) {
                        return { themeData: previousThemeData, compressedImage: null, imageCompressionFailed: false };
                    }
                    throw error;
                }
                onStatusUpdate('Retrying...');
                await wait();
                continue;
            }

            if (proxyResponse.retry) {
                console.log(`Proxy requested retry (attempt ${attempt}). Message: ${proxyResponse.message}`);
                if (attempt >= PROXY_FINAL_ATTEMPT) {
                    throw new Error('The theme service did not return a theme.');
                }
                onStatusUpdate(proxyResponse.message || 'Generating...');
                if (proxyResponse.themeData && proxyResponse.includesThemeData) {
                    previousThemeData = proxyResponse.themeData;
                }
                await wait();
                attempt++;
                continue;
            }

            const { themeData, backgroundImage } = proxyResponse;
            let compressedImage = null;
            let imageCompressionFailed = false;

            if (backgroundImage && backgroundImage.inlineData && backgroundImage.inlineData.data) {
                onStatusUpdate('Compressing background image...');
                const cleanBase64 = backgroundImage.inlineData.data.replace(/[\r\n\s]+/g, '');
                const mimeType = backgroundImage.inlineData.mimeType || 'image/png';
                const backgroundImageDataUrl = `data:${mimeType};base64,${cleanBase64}`;

                try {
                    compressedImage = await compressImageToBase64JPEG(backgroundImageDataUrl, 0.85);
                } catch (compressionError) {
                    // Continue with a color-only theme.
                    console.error('Image compression failed:', compressionError);
                    imageCompressionFailed = true;
                }
            }

            return { themeData, compressedImage, imageCompressionFailed };
        }
    }


export { compressImageToBase64JPEG, processAndAddTheme, generateThemeApi };
