// Compiled into the temporary fixture directory. Everything runs in this test's Electron process.
#import <AppKit/AppKit.h>
#include <node_api.h>

static napi_value result(napi_env env, id object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
    napi_value value;
    napi_create_string_utf8(env, data.bytes, data.length, &value);
    return value;
}

static napi_value snapshot(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value args[1];
    uint32_t popup;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    napi_get_value_uint32(env, args[0], &popup);
    NSArray *rows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    NSMutableArray *windows = [NSMutableArray array];
    for (NSDictionary *row in rows) {
        NSNumber *wid = row[(id)kCGWindowNumber];
        pid_t owner = [row[(id)kCGWindowOwnerPID] intValue];
        NSString *bundle = [[NSRunningApplication runningApplicationWithProcessIdentifier:owner] bundleIdentifier] ?: @"";
        NSString *service = bundle.lowercaseString;
        BOOL ime = [service hasPrefix:@"com.apple."] && ([service containsString:@"inputmethod"] || [service containsString:@"textinput"] || [service containsString:@".imk"] || [service containsString:@"inputtoolkit"]);
        // Some system XPC helpers are absent from NSRunningApplication's bundle list.
        NSString *helper = row[(id)kCGWindowOwnerName] ?: @"";
        if (!ime && [@[@"SCIM", @"SCIM_Extension", @"imklaunchagent", @"CursorUIViewService", @"TextInputMenuAgent"] containsObject:helper]) {
            ime = YES;
            bundle = helper;
        }
        if (owner != getpid() && !ime) continue;
        [windows addObject:@{@"id":wid, @"owner":owner == getpid() ? @"fixture" : bundle, @"layer":row[(id)kCGWindowLayer], @"rect":row[(id)kCGWindowBounds]}];
    }
    return result(env, @{@"windows":windows, @"key":@(NSApp.keyWindow.windowNumber == popup), @"ime":NSTextInputContext.currentInputContext.selectedKeyboardInputSource ?: @"", @"pidEvents":@(CGPreflightPostEventAccess())});
}

static napi_value key(napi_env env, napi_callback_info info) {
    size_t count = 2;
    napi_value args[2];
    uint32_t popup, index;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    napi_get_value_uint32(env, args[0], &popup);
    napi_get_value_uint32(env, args[1], &index);
    NSArray *letters = @[@"n", @"i", @"h", @"a", @"o", @"\x1b"];
    unsigned short codes[] = {45, 34, 4, 0, 31, 53};
    if (index >= letters.count || !NSApp.isActive || NSApp.keyWindow.windowNumber != popup) {
        napi_throw_error(env, NULL, "Fixture editor is not the active native key window");
        return NULL;
    }
    for (NSNumber *eventType in @[@(NSEventTypeKeyDown), @(NSEventTypeKeyUp)]) {
        if (CGPreflightPostEventAccess()) {
            CGEventRef event = CGEventCreateKeyboardEvent(NULL, codes[index], eventType.integerValue == NSEventTypeKeyDown);
            CGEventPostToPid(getpid(), event);
            CFRelease(event);
            continue;
        }
        NSEvent *event = [NSEvent keyEventWithType:eventType.integerValue location:NSZeroPoint modifierFlags:0 timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:popup context:nil characters:letters[index] charactersIgnoringModifiers:letters[index] isARepeat:NO keyCode:codes[index]];
        [NSApp postEvent:event atStart:NO];
    }
    return result(env, @{});
}

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        {"snapshot", NULL, snapshot, NULL, NULL, NULL, napi_default, NULL},
        {"key", NULL, key, NULL, NULL, NULL, napi_default, NULL}
    };
    napi_define_properties(env, exports, 2, methods);
    return exports;
}
