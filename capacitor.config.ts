import { readFileSync } from 'fs';
import { CapacitorConfig } from '@capacitor/cli';

const { dependencies, devDependencies } = JSON.parse(readFileSync('./package.json', 'utf8'));

const config: CapacitorConfig = {
	appId: 'app.shockwallet.my',
	appName: 'SHOCKWALLET',
	webDir: 'dist',
	server: {
		androidScheme: 'https',
	},
	android: {
		// Android uses SystemBars and CSS insets. Keep the legacy background overlay on iOS only.
		includePlugins: Object.keys({ ...dependencies, ...devDependencies })
			// QR scanning uses its own CameraX implementation, so omit the unused photo editor.
			.filter(name => name !== '@capacitor/status-bar' && name !== '@capacitor/camera'),
	},
	plugins: {
		App: {
			iosScheme: "shockwallet",
			androidScheme: "shockwallet"
		},
		BarcodeScanning: {
			photoLibraryUsageDescription: "To scan QR codes using the camera"
		},
		SystemBars: {
			insetsHandling: "css",
			animation: "NONE"
		},
		StatusBar: {
			overlaysWebView: false,
		},
		SplashScreen: {
			backgroundColor: "#15191c",
			androidScaleType: "CENTER_CROP",
			launchAutoHide: false,
			splashFullScreen: true,
		},
		LocalNotifications: {
			smallIcon: "ic_notification",
			iconColor: "#29abe2",
		},
		PushNotifications: {
			presentationOptions: ["badge", "sound", "alert"]
		},
		CapacitorHttp: {
			enabled: true
		},
	}
};

export default config;
