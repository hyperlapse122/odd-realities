package com.oddrealities.example;

import android.app.Application;
import com.lynx.tasm.LynxEnv;
import com.oddrealities.lynx.OddBleModule;

public class ExampleApplication extends Application {
  @Override
  public void onCreate() {
    super.onCreate();
    com.facebook.drawee.backends.pipeline.Fresco.initialize(this);
    com.lynx.tasm.service.LynxServiceCenter.inst().registerService(com.lynx.service.image.LynxImageService.getInstance());
    LynxEnv.inst().init(this, null, null, new com.lynx.xelement.XElementBehaviors());
    LynxEnv.inst().registerModule("ExampleAdb", ExampleAdb.class);
    LynxEnv.inst().registerModule("ExampleGallery", ExampleGallery.class);
    LynxEnv.inst().registerModule("ExampleNotifications", ExampleNotifications.class);
    LynxEnv.inst().registerModule("OddBle", OddBleModule.class);
    LynxEnv.inst().registerModule("ExampleSocket", ExampleSocket.class);
    LynxEnv.inst().registerModule("ExampleDiscovery", ExampleDiscovery.class);
    LynxEnv.inst().registerModule("ExampleFiles", ExampleFiles.class);
    LynxEnv.inst().registerModule("ExampleAudio", ExampleAudio.class);
  }
}
