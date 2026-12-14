package io.swagger.v3.oas.annotations.media;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;

@Retention(RetentionPolicy.RUNTIME)
public @interface Schema {
    Class<?> implementation() default Void.class;
    Class<?>[] oneOf() default {};
    String description() default "";
    String example() default "";
    boolean required() default false;
    boolean nullable() default false;
    RequiredMode requiredMode() default RequiredMode.AUTO;

    enum RequiredMode {
        AUTO,
        REQUIRED,
        NOT_REQUIRED
    }
}
