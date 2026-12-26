#import <UIKit/UIKit.h>
#import <Lynx/LynxEnv.h>
#import <Lynx/LynxConfig.h>
#import <Lynx/LynxTemplateProvider.h>
#import <Lynx/LynxView.h>
#import <OddBle/OddBle.h>

@interface BundleProvider : NSObject <LynxTemplateProvider>
@end
@implementation BundleProvider
- (void)loadTemplateWithUrl:(NSString *)url onComplete:(LynxTemplateLoadBlock)callback {
  NSString *path = [[NSBundle mainBundle] pathForResource:url ofType:@"bundle"];
  NSError *error = nil;
  NSData *data = path ? [NSData dataWithContentsOfFile:path options:0 error:&error] : nil;
  if (!data && !error) {
    error = [NSError errorWithDomain:@"OddRealitiesLynx" code:1 userInfo:@{NSLocalizedDescriptionKey: @"Lynx bundle not found"}];
  }
  callback(data, error);
}
@end

@interface LynxController : UIViewController
@property(nonatomic, strong) LynxView *lynxView;
@end
@implementation LynxController
- (void)viewDidLoad {
  [super viewDidLoad];
  self.view.backgroundColor = UIColor.whiteColor;
  self.lynxView = [[LynxView alloc] initWithBuilderBlock:^(LynxViewBuilder *builder) {
    builder.screenSize = self.view.bounds.size;
    builder.fontScale = 1.0;
  }];
  self.lynxView.layoutWidthMode = LynxViewSizeModeExact;
  self.lynxView.layoutHeightMode = LynxViewSizeModeExact;
  self.lynxView.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [self.view addSubview:self.lynxView];
  [self.lynxView loadTemplateFromURL:@"main.lynx" initData:nil];
}
- (void)viewDidLayoutSubviews {
  [super viewDidLayoutSubviews];
  self.lynxView.frame = self.view.bounds;
  self.lynxView.preferredLayoutWidth = self.view.bounds.size.width;
  self.lynxView.preferredLayoutHeight = self.view.bounds.size.height;
}
@end

@interface AppDelegate : UIResponder <UIApplicationDelegate>
@property(nonatomic, strong) UIWindow *window;
@end
@implementation AppDelegate
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
  LynxEnv *env = [LynxEnv sharedInstance];
  LynxConfig *config = [[LynxConfig alloc] initWithProvider:[BundleProvider new]];
  [config registerModule:OddBle.class];
  [config registerModule:NSClassFromString(@"ExampleSocket")];
  [config registerModule:NSClassFromString(@"ExampleDiscovery")];
  [config registerModule:NSClassFromString(@"ExampleFiles")];
  [config registerModule:NSClassFromString(@"ExampleAudio")];
  [config registerModule:NSClassFromString(@"ExampleGallery")];
  [env prepareConfig:config];
  self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
  self.window.rootViewController = [LynxController new];
  [self.window makeKeyAndVisible];
  return YES;
}
@end

int main(int argc, char *argv[]) {
  @autoreleasepool {
    return UIApplicationMain(argc, argv, nil, NSStringFromClass(AppDelegate.class));
  }
}
